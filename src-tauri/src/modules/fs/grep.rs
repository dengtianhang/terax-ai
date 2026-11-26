use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use globset::{Glob, GlobSet, GlobSetBuilder};
use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::{WalkBuilder, WalkState};
use serde::Serialize;
use tauri::{Manager, State, WebviewWindow};

use super::search_session::SearchSessions;

use super::search_read::{read_candidate, SearchReadError, SearchRoot};
use super::{blocking, display_path, to_canon};
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};

const PREVIEW_SCALARS: usize = 1024;
const PREVIEW_RANGES: usize = 64;
const DEFAULT_MAX_RESULTS: usize = 200;
const HARD_MAX_RESULTS: usize = 2000;

/// Walker threads per search. The default is one per core, which for a burst of
/// keystrokes spawned a dozen threads per query.
const WALK_THREADS: usize = 4;

#[derive(Serialize)]
pub struct GrepHit {
    pub path: String,
    pub rel: String,
    pub line: u64,
    pub text: String,
    pub ranges: Vec<[usize; 2]>,
    pub preview_truncated: bool,
}

#[derive(Serialize)]
pub struct GrepResponse {
    pub hits: Vec<GrepHit>,
    pub truncated: bool,
    pub files_scanned: usize,
    /// Stopped early because a newer query replaced this one.
    pub cancelled: bool,
    pub incomplete: bool,
    pub read_errors: usize,
}

fn build_globset(patterns: &[String]) -> Result<Option<GlobSet>, String> {
    if patterns.is_empty() {
        return Ok(None);
    }
    let mut b = GlobSetBuilder::new();
    for p in patterns {
        let g = Glob::new(p).map_err(|e| format!("bad glob {p:?}: {e}"))?;
        b.add(g);
    }
    let set = b.build().map_err(|e| format!("globset build: {e}"))?;
    Ok(Some(set))
}

fn escape_literal(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        if "\\.+*?()|[]{}^$".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn preview(
    text: &str,
    matcher: &RegexMatcher,
    cancel: &(dyn Fn() -> bool + Sync),
) -> io::Result<(String, Vec<[usize; 2]>, bool)> {
    if cancel() {
        return Err(io::Error::other("CANCELLED"));
    }
    let original = text;
    let first = matcher
        .find(original.as_bytes())
        .map_err(|_| io::Error::other("SCAN_FAILED"))?
        .ok_or_else(|| io::Error::other("SCAN_FAILED"))?;
    let text = original.strip_suffix('\n').unwrap_or(original);
    let text = text.strip_suffix('\r').unwrap_or(text);
    let first_start = first.start().min(text.len());
    let first_end = first.end().min(text.len());
    let initial_end = text
        .char_indices()
        .nth(PREVIEW_SCALARS)
        .map_or(text.len(), |(index, _)| index);
    let start = if first_end <= initial_end {
        0
    } else {
        text[..first_start]
            .char_indices()
            .rev()
            .nth(PREVIEW_SCALARS / 4 - 1)
            .map_or(0, |(index, _)| index)
    };
    let end = text[start..]
        .char_indices()
        .nth(PREVIEW_SCALARS)
        .map_or(text.len(), |(index, _)| start + index);
    let preview = &text[start..end];
    let mut ranges = Vec::new();
    let mut omitted = start > 0 || end < text.len();
    let mut cancelled = false;
    matcher
        .find_iter(original.as_bytes(), |matched| {
            if cancel() {
                cancelled = true;
                return false;
            }
            if matched.start() >= text.len() {
                return true;
            }
            let from = matched.start().max(start);
            let to = matched.end().min(end);
            if from >= end || ranges.len() == PREVIEW_RANGES {
                omitted = true;
                return false;
            }
            if !text.is_char_boundary(from) || !text.is_char_boundary(to) {
                return false;
            }
            if from < to {
                ranges.push([
                    text[start..from].encode_utf16().count(),
                    text[start..to].encode_utf16().count(),
                ]);
            }
            true
        })
        .map_err(|_| io::Error::other("SCAN_FAILED"))?;
    if cancelled {
        return Err(io::Error::other("CANCELLED"));
    }
    Ok((preview.to_string(), ranges, omitted))
}

struct CancellableBytes<'a> {
    bytes: &'a [u8],
    cancel: &'a (dyn Fn() -> bool + Sync),
}

impl Read for CancellableBytes<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if (self.cancel)() {
            return Err(io::Error::other("CANCELLED"));
        }
        let count = buffer.len().min(64 * 1024);
        self.bytes.read(&mut buffer[..count])
    }
}

fn root_error(error: SearchReadError) -> String {
    match error {
        SearchReadError::NotAuthorized | SearchReadError::PolicyDenied => "NOT_AUTHORIZED",
        SearchReadError::Cancelled => "CANCELLED",
        SearchReadError::InvalidPath | SearchReadError::Unsupported => "ROOT_UNAVAILABLE",
        SearchReadError::Io(error) => {
            drop(error);
            "ROOT_UNAVAILABLE"
        }
    }
    .into()
}

#[allow(clippy::too_many_arguments)]
fn search_tree(
    root_path: &Path,
    root_display: &str,
    workspace: &WorkspaceEnv,
    matcher: &RegexMatcher,
    globs: &Option<GlobSet>,
    cap: usize,
    cancel: &(dyn Fn() -> bool + Sync),
    safe_root: &SearchRoot,
    interactive: bool,
) -> GrepResponse {
    let walker = WalkBuilder::new(root_path)
        .hidden(true)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .parents(true)
        .follow_links(false)
        .threads(WALK_THREADS)
        .build_parallel();

    let hits: Arc<Mutex<Vec<GrepHit>>> = Arc::new(Mutex::new(Vec::new()));
    let scanned = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));
    let read_errors = AtomicUsize::new(0);

    walker.run(|| {
        let matcher = matcher.clone();
        let globs = globs.clone();
        let hits = hits.clone();
        let scanned = scanned.clone();
        let truncated = truncated.clone();
        let root_path = root_path.to_path_buf();
        let root_display = root_display.to_string();
        let workspace = workspace.clone();
        let read_errors = &read_errors;

        Box::new(move |dent_res| {
            if truncated.load(Ordering::Relaxed) || cancel() {
                return WalkState::Quit;
            }
            #[cfg(test)]
            let dent_res = tests::walk_result(dent_res);
            let dent = match dent_res {
                Ok(d) => d,
                Err(_) => {
                    read_errors.fetch_add(1, Ordering::Relaxed);
                    return WalkState::Continue;
                }
            };
            if dent.error().is_some() {
                read_errors.fetch_add(1, Ordering::Relaxed);
            }
            if !dent.file_type().map(|t| t.is_file()).unwrap_or(false) {
                return WalkState::Continue;
            }
            let path = dent.path();
            let rel = match path.strip_prefix(&root_path) {
                Ok(r) => to_canon(r),
                Err(_) => {
                    read_errors.fetch_add(1, Ordering::Relaxed);
                    return WalkState::Continue;
                }
            };
            if let Some(set) = globs.as_ref() {
                if !set.is_match(&rel) {
                    return WalkState::Continue;
                }
            }
            scanned.fetch_add(1, Ordering::Relaxed);
            let bytes = match read_candidate(safe_root, Path::new(&rel), cancel) {
                Ok(Some(bytes)) => bytes,
                Ok(None) | Err(SearchReadError::PolicyDenied) => return WalkState::Continue,
                Err(SearchReadError::Cancelled) => return WalkState::Quit,
                Err(_) => {
                    read_errors.fetch_add(1, Ordering::Relaxed);
                    return WalkState::Continue;
                }
            };
            let abs = display_path(path, &root_path, &root_display, &workspace);
            let mut searcher = SearcherBuilder::new()
                .binary_detection(BinaryDetection::quit(b'\x00'))
                .line_number(true)
                .build();
            // 先完成本文件的严格UTF8匹配，失败时不发布其前缀命中。
            let mut file_hits = Vec::new();
            let mut file_extra = false;
            let result = searcher.search_reader(
                &matcher,
                CancellableBytes {
                    bytes: &bytes,
                    cancel,
                },
                UTF8(|line_num, text| {
                    if cancel() || truncated.load(Ordering::Relaxed) {
                        return Ok(false);
                    }
                    if file_hits.len() >= cap {
                        file_extra = true;
                        return Ok(false);
                    }
                    let (text, ranges, preview_truncated) = if interactive {
                        preview(text, &matcher, cancel)?
                    } else {
                        (text.trim_end_matches('\n').to_string(), Vec::new(), false)
                    };
                    file_hits.push(GrepHit {
                        path: abs.clone(),
                        rel: rel.clone(),
                        line: line_num,
                        text,
                        ranges,
                        preview_truncated,
                    });
                    Ok(true)
                }),
            );
            if result.is_err() {
                if !cancel() {
                    read_errors.fetch_add(1, Ordering::Relaxed);
                }
                return WalkState::Continue;
            }
            if cancel() {
                return WalkState::Quit;
            }
            let mut guard = hits.lock().unwrap();
            let remaining = cap.saturating_sub(guard.len());
            if file_extra || file_hits.len() > remaining {
                truncated.store(true, Ordering::Relaxed);
            }
            guard.extend(file_hits.into_iter().take(remaining));

            WalkState::Continue
        })
    });

    let final_hits = Arc::try_unwrap(hits)
        .map(|m| m.into_inner().unwrap())
        .unwrap_or_default();

    let cancelled = cancel();
    let read_errors = read_errors.load(Ordering::Relaxed);
    GrepResponse {
        hits: if cancelled { Vec::new() } else { final_hits },
        truncated: !cancelled && truncated.load(Ordering::Relaxed),
        files_scanned: scanned.load(Ordering::Relaxed),
        cancelled,
        incomplete: read_errors > 0,
        read_errors,
    }
}

#[tauri::command]
pub async fn fs_grep(
    pattern: String,
    root: String,
    glob: Option<Vec<String>>,
    case_insensitive: Option<bool>,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<GrepResponse, String> {
    blocking(move || {
        run_grep(
            pattern,
            root,
            glob,
            case_insensitive,
            max_results,
            workspace,
        )
    })
    .await
}

pub fn run_grep(
    pattern: String,
    root: String,
    glob: Option<Vec<String>>,
    case_insensitive: Option<bool>,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<GrepResponse, String> {
    if pattern.is_empty() {
        return Err("empty pattern".into());
    }
    let workspace = WorkspaceEnv::from_option(workspace);
    let root_path = resolve_path(&root, &workspace);
    let safe_root = SearchRoot::open(&root_path, |_| true).map_err(root_error)?;
    let cap = max_results
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, HARD_MAX_RESULTS);

    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(case_insensitive.unwrap_or(false))
        .line_terminator(Some(b'\n'))
        .build(&pattern)
        .map_err(|e| format!("bad regex: {e}"))?;

    let globs = build_globset(glob.as_deref().unwrap_or(&[]))?;

    Ok(search_tree(
        &root_path,
        &root,
        &workspace,
        &matcher,
        &globs,
        cap,
        &|| false,
        &safe_root,
        false,
    ))
}

/// 页面身份和 generation 在安排 blocking 工作前登记。
#[tauri::command]
#[expect(clippy::too_many_arguments, reason = "Tauri flat IPC arguments plus trusted injected context")]
pub async fn fs_grep_interactive(
    window: WebviewWindow,
    sessions: State<'_, SearchSessions>,
    pattern: String,
    root: String,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
    page_epoch: String,
    consumer: Option<String>,
    request_id: Option<u64>,
) -> Result<GrepResponse, String> {
    let ticket = sessions.register(window.label(), Some(&page_epoch), consumer.as_deref(), request_id)?;
    let app = window.app_handle().clone();
    blocking(move || {
        interactive_worker(pattern, root, max_results, workspace, &app.state::<WorkspaceRegistry>(), &|| ticket.is_superseded())
    }).await.map_err(|error| match error.as_str() {
        "ROOT_UNAVAILABLE" | "NOT_AUTHORIZED" | "INVALID_QUERY" | "CANCELLED" => error,
        _ => "SCAN_FAILED".into(),
    })
}

pub fn run_grep_interactive(
    pattern: String,
    root: String,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
    cancel: &(dyn Fn() -> bool + Sync),
) -> Result<GrepResponse, String> {
    run_grep_interactive_authorized(pattern, root, max_results, workspace, cancel, &|_| true)
}

pub fn run_grep_interactive_authorized(
    pattern: String,
    root: String,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
    cancel: &(dyn Fn() -> bool + Sync),
    authorize: &(dyn Fn(&Path) -> bool + Sync),
) -> Result<GrepResponse, String> {
    if pattern.trim().is_empty() {
        return Err("INVALID_QUERY".into());
    }
    let workspace = WorkspaceEnv::from_option(workspace);
    let root_path = resolve_path(&root, &workspace);
    let safe_root = SearchRoot::open(&root_path, authorize).map_err(root_error)?;
    let cap = max_results
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, HARD_MAX_RESULTS);

    let matcher = RegexMatcherBuilder::new()
        .case_smart(true)
        .line_terminator(Some(b'\n'))
        .build(&escape_literal(&pattern))
        .map_err(|_| "INVALID_QUERY".to_string())?;

    Ok(search_tree(
        &root_path, &root, &workspace, &matcher, &None, cap, cancel, &safe_root, true,
    ))
}

fn interactive_worker(
    pattern: String, root: String, max_results: Option<usize>, workspace: Option<WorkspaceEnv>,
    registry: &WorkspaceRegistry, cancel: &(dyn Fn() -> bool + Sync),
) -> Result<GrepResponse, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    if workspace.is_wsl() {
        return Err("ROOT_UNAVAILABLE".into());
    }
    if !Path::new(&root).is_absolute() {
        return Err("INVALID_QUERY".into());
    }
    if cancel() {
        return Ok(GrepResponse { hits: Vec::new(), truncated: false, files_scanned: 0, cancelled: true, incomplete: false, read_errors: 0 });
    }
    run_grep_interactive_authorized(pattern, root, max_results, Some(workspace), cancel, &|opened| registry.is_authorized(opened))
}

#[derive(Serialize)]
pub struct GlobHit {
    pub path: String,
    pub rel: String,
}

#[derive(Serialize)]
pub struct GlobResponse {
    pub hits: Vec<GlobHit>,
    pub truncated: bool,
}

#[tauri::command]
pub async fn fs_glob(
    pattern: String,
    root: String,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<GlobResponse, String> {
    blocking(move || run_glob(pattern, root, max_results, workspace)).await
}

pub fn run_glob(
    pattern: String,
    root: String,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<GlobResponse, String> {
    if pattern.is_empty() {
        return Err("empty pattern".into());
    }
    let workspace = WorkspaceEnv::from_option(workspace);
    let root_path = resolve_path(&root, &workspace);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {root}"));
    }
    let cap = max_results.unwrap_or(500).clamp(1, HARD_MAX_RESULTS);

    let glob = Glob::new(&pattern).map_err(|e| format!("bad glob: {e}"))?;
    let mut gb = GlobSetBuilder::new();
    gb.add(glob);
    let set = gb.build().map_err(|e| format!("globset build: {e}"))?;

    let walker = WalkBuilder::new(&root_path)
        .hidden(true)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .parents(true)
        .follow_links(false)
        .build();

    let mut hits: Vec<GlobHit> = Vec::new();
    let mut truncated = false;
    for dent in walker.flatten() {
        if hits.len() >= cap {
            truncated = true;
            break;
        }
        if !dent.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = dent.path();
        let rel = match path.strip_prefix(&root_path) {
            Ok(r) => to_canon(r),
            Err(_) => continue,
        };
        if !set.is_match(&rel) {
            continue;
        }
        hits.push(GlobHit {
            path: display_path(path, &root_path, &root, &workspace),
            rel,
        });
    }

    Ok(GlobResponse { hits, truncated })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_worker_distinguishes_invalid_root_from_unsupported_backend() {
        let registry = WorkspaceRegistry::default();
        for root in ["", "relative/root"] {
            let result = interactive_worker("needle".into(), root.into(), None, None, &registry, &|| panic!("无效路径不得进入扫描"));
            assert!(matches!(result, Err(ref e) if e == "INVALID_QUERY"));
        }
        let result = interactive_worker("needle".into(), "/project".into(), None, Some(WorkspaceEnv::Wsl { distro: "Ubuntu".into() }), &registry, &|| panic!("未支持后端不得进入扫描"));
        assert!(matches!(result, Err(ref e) if e == "ROOT_UNAVAILABLE"));
    }

    #[test]
    fn command_worker_retired_before_blocking_does_not_open_unavailable_root() {
        let registry = WorkspaceRegistry::default();
        let dir = tempfile::tempdir().unwrap();
        let result = interactive_worker("needle".into(), to_canon(dir.path().join("missing")), None, None, &registry, &|| true);
        let out = result.expect("预先退役 ticket 不能再访问磁盘根");
        assert!(out.cancelled); assert!(out.hits.is_empty()); assert_eq!(out.files_scanned, 0);
        assert!(!out.truncated); assert!(!out.incomplete); assert_eq!(out.read_errors, 0);
    }

    #[test]
    fn command_worker_denies_unregistered_real_root_before_matching() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("ordinary.txt"), "needle").unwrap();
        let registry = WorkspaceRegistry::default();
        let polls = AtomicUsize::new(0);
        let result = interactive_worker("needle".into(), to_canon(dir.path()), None, None, &registry, &|| { polls.fetch_add(1, Ordering::SeqCst); false });
        assert!(matches!(result, Err(ref e) if e == "NOT_AUTHORIZED"), "真实互动命令必须调用已授权 worker");
        assert_eq!(polls.load(Ordering::SeqCst), 1, "仅入口取消检查，未进入遍历或内容读取");
        assert!(!registry.is_authorized(&std::fs::canonicalize(dir.path()).unwrap()));
        registry.authorize(dir.path()).unwrap();
        assert_eq!(interactive_worker("needle".into(), to_canon(dir.path()), None, None, &registry, &|| false).unwrap().hits.len(), 1);
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join("ordinary.txt"), "needle").unwrap();
        registry.authorize(other.path()).unwrap();
        assert_eq!(interactive_worker("needle".into(), to_canon(other.path()), None, None, &registry, &|| false).unwrap().hits.len(), 1, "全局授权不是活动 Space 选择，活动 scope 由前端过滤");
    }

    #[test]
    fn command_worker_rejects_wrong_environment_without_polling_scan() {
        let dir = tempfile::tempdir().unwrap();
        let registry = WorkspaceRegistry::default(); registry.authorize(dir.path()).unwrap();
        let polls = AtomicUsize::new(0);
        let result = interactive_worker("needle".into(), to_canon(dir.path()), None, Some(WorkspaceEnv::Wsl { distro: "wrong".into() }), &registry, &|| { polls.fetch_add(1, Ordering::SeqCst); false });
        assert!(matches!(result, Err(ref e) if e == "ROOT_UNAVAILABLE"));
        assert_eq!(polls.load(Ordering::SeqCst), 0);
    }

    fn scan_json(text: &[u8], pattern: &str) -> serde_json::Value {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), text).unwrap();
        let out = run_grep_interactive(
            pattern.into(),
            dir.path().to_string_lossy().into_owned(),
            None,
            None,
            &|| false,
        )
        .unwrap();
        serde_json::to_value(out).unwrap()
    }

    #[test]
    fn scanner_metadata_utf16_and_crlf_are_preview_relative() {
        let out = scan_json("中文𠮷中文𠮷中文\r\n".as_bytes(), "𠮷");
        assert_eq!(out["hits"][0]["text"], "中文𠮷中文𠮷中文");
        assert_eq!(
            out["hits"][0]["ranges"],
            serde_json::json!([[2, 4], [6, 8]])
        );
        assert_eq!(out["hits"][0]["preview_truncated"], false);
        assert_eq!(out["incomplete"], false);
        assert_eq!(out["read_errors"], 0);
    }

    #[test]
    fn scanner_preview_internal_cr_contract() {
        let text = format!("{}\rX\n", "a".repeat(1023));
        let out = scan_json(text.as_bytes(), "a\r");
        assert_eq!(out["hits"].as_array().unwrap().len(), 1);
        assert_eq!(out["hits"][0]["text"], format!("{}\r", "a".repeat(1023)));
        assert_eq!(out["hits"][0]["ranges"], serde_json::json!([[1022, 1024]]));
        assert_eq!(out["hits"][0]["preview_truncated"], true);
        assert_eq!(out["incomplete"], false);
        assert_eq!(out["read_errors"], 0);
    }

    #[test]
    fn scanner_preview_keeps_late_match_and_bounds_unicode_scalars() {
        let text = format!("{}needle\r\n", "𠮷".repeat(3000));
        let out = scan_json(text.as_bytes(), "needle");
        let preview = out["hits"][0]["text"].as_str().unwrap();
        assert!(preview.chars().count() <= 1024);
        assert!(preview.contains("needle"));
        assert_eq!(out["hits"][0]["ranges"], serde_json::json!([[512, 518]]));
        assert_eq!(out["hits"][0]["preview_truncated"], true);
    }

    #[test]
    fn scanner_invalid_utf8_is_not_lossily_published_and_reports_partial_zero() {
        let out = scan_json(b"needle\xff\n", "needle");
        assert_eq!(out["hits"], serde_json::json!([]));
        assert_eq!(out["read_errors"], 1);
        assert_eq!(out["incomplete"], true);
    }

    #[test]
    fn scanner_invalid_utf8_discards_failed_file_prefix_but_keeps_other_success() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("bad.txt"), b"needle\nneedle\xff\n").unwrap();
        std::fs::write(dir.path().join("good.txt"), b"needle\n").unwrap();
        let out = run_grep_interactive(
            "needle".into(),
            dir.path().to_string_lossy().into_owned(),
            None,
            None,
            &|| false,
        )
        .unwrap();
        let out = serde_json::to_value(out).unwrap();
        assert_eq!(out["hits"].as_array().unwrap().len(), 1);
        assert_eq!(out["hits"][0]["rel"], "good.txt");
        assert_eq!(out["read_errors"], 1);
        assert_eq!(out["incomplete"], true);
    }

    #[test]
    fn scanner_invalid_utf8_on_nonmatching_line_keeps_existing_decode_policy() {
        let out = scan_json(b"other\xff\nneedle\n", "needle");
        assert_eq!(out["hits"].as_array().unwrap().len(), 1);
        assert_eq!(out["hits"][0]["line"], 2);
        assert_eq!(out["hits"][0]["text"], "needle");
    }

    #[test]
    fn scanner_limit_counts_matching_lines_and_only_reports_confirmed_extra() {
        for count in [0, 2000, 2001] {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join("a.txt"), "needle needle\n".repeat(count)).unwrap();
            let out = run_grep_interactive(
                "needle".into(),
                dir.path().to_string_lossy().into_owned(),
                Some(2000),
                None,
                &|| false,
            )
            .unwrap();
            assert_eq!(out.hits.len(), count.min(2000));
            assert_eq!(out.truncated, count > 2000);
            assert_eq!(out.files_scanned, 1);
        }
    }

    #[test]
    fn scanner_ranges_stop_at_64_and_mark_omission() {
        for (count, omitted) in [(64, false), (65, true)] {
            let out = scan_json("𠮷".repeat(count).as_bytes(), "𠮷");
            let ranges = out["hits"][0]["ranges"].as_array().expect("UTF16 ranges");
            assert_eq!(ranges.len(), 64);
            assert_eq!(ranges[0], serde_json::json!([0, 2]));
            assert_eq!(ranges[63], serde_json::json!([126, 128]));
            assert_eq!(out["hits"][0]["preview_truncated"], omitted);
        }
    }

    #[cfg(windows)]
    #[test]
    fn scanner_real_io_failure_reports_partial_with_or_without_success() {
        use std::os::windows::fs::OpenOptionsExt;
        for include_good in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join("blocked.txt"), "needle\n").unwrap();
            let held = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(dir.path().join("blocked.txt"))
                .unwrap();
            if include_good {
                std::fs::write(dir.path().join("good.txt"), "needle\n").unwrap();
            }
            let out = run_grep_interactive(
                "needle".into(),
                dir.path().to_string_lossy().into_owned(),
                None,
                None,
                &|| false,
            )
            .unwrap();
            let out = serde_json::to_value(out).unwrap();
            assert_eq!(
                out["hits"].as_array().unwrap().len(),
                usize::from(include_good)
            );
            assert_eq!(out["incomplete"], true);
            assert_eq!(out["read_errors"], 1);
            assert_eq!(out["files_scanned"], 1 + usize::from(include_good));
            drop(held);
        }
    }

    #[test]
    fn scanner_late_nul_discards_prefix_and_secret_alias_does_not_taint_normal() {
        let dir = tempfile::tempdir().unwrap();
        let mut binary = b"needle\n".to_vec();
        binary.extend(vec![b'x'; 70 * 1024]);
        binary.push(0);
        std::fs::write(dir.path().join("binary.txt"), binary).unwrap();
        std::fs::write(dir.path().join("normal.txt"), "needle\n").unwrap();
        std::fs::hard_link(
            dir.path().join("normal.txt"),
            dir.path().join("credentials.backup"),
        )
        .unwrap();
        let out = run_grep_interactive(
            "needle".into(),
            dir.path().to_string_lossy().into_owned(),
            None,
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(out.hits.len(), 1);
        assert_eq!(out.hits[0].rel, "normal.txt");
        let out = serde_json::to_value(out).unwrap();
        assert_eq!(out["incomplete"], false);
        assert_eq!(out["read_errors"], 0);
        assert_eq!(out["files_scanned"], 3);
    }

    static FAIL_WALK: AtomicBool = AtomicBool::new(false);
    pub(super) fn walk_result(
        result: Result<ignore::DirEntry, ignore::Error>,
    ) -> Result<ignore::DirEntry, ignore::Error> {
        if result
            .as_ref()
            .is_ok_and(|entry| entry.file_name() == "walk-failure")
            && FAIL_WALK.load(Ordering::SeqCst)
        {
            Err(ignore::Error::Io(io::Error::other(
                "synthetic traversal failure",
            )))
        } else {
            result
        }
    }

    #[test]
    fn scanner_traversal_error_is_not_complete_empty() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("walk-failure")).unwrap();
        std::fs::write(dir.path().join("a.txt"), "other\n").unwrap();
        FAIL_WALK.store(true, Ordering::SeqCst);
        let result = run_grep_interactive(
            "needle".into(),
            dir.path().to_string_lossy().into_owned(),
            None,
            None,
            &|| false,
        );
        FAIL_WALK.store(false, Ordering::SeqCst);
        let out = result.unwrap();
        assert!(out.hits.is_empty());
        assert!(out.incomplete);
        assert_eq!(out.read_errors, 1);
    }

    #[test]
    fn scanner_exact_supplementary_plane_fixture_uses_utf16_not_byte_offsets() {
        let out = scan_json("𠮷中文𠮷中文\r\n".as_bytes(), "中文");
        assert_eq!(
            out["hits"][0]["ranges"],
            serde_json::json!([[2, 4], [6, 8]])
        );
    }

    #[test]
    fn scanner_authorized_entry_checks_opened_root_and_redacts_errors() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "needle\n").unwrap();
        let root = dir.path().to_string_lossy().into_owned();
        let expected = std::fs::canonicalize(dir.path()).unwrap();
        let seen = AtomicBool::new(false);
        let out = run_grep_interactive_authorized(
            "needle".into(),
            root.clone(),
            None,
            None,
            &|| false,
            &|path| {
                seen.store(true, Ordering::SeqCst);
                path == expected
            },
        )
        .unwrap();
        assert!(seen.load(Ordering::SeqCst));
        assert_eq!(out.hits.len(), 1);
        let content_polls = AtomicUsize::new(0);
        let err = run_grep_interactive_authorized(
            "needle".into(),
            root,
            None,
            None,
            &|| {
                content_polls.fetch_add(1, Ordering::SeqCst);
                false
            },
            &|_| false,
        )
        .err()
        .unwrap();
        assert_eq!(err, "NOT_AUTHORIZED");
        assert_eq!(content_polls.load(Ordering::SeqCst), 0);
        let err = run_grep_interactive_authorized(
            "needle".into(),
            dir.path().join("not-there").to_string_lossy().into_owned(),
            None,
            None,
            &|| false,
            &|_| true,
        )
        .err()
        .unwrap();
        assert_eq!(err, "ROOT_UNAVAILABLE");
    }

    #[test]
    fn scanner_match_callback_cancellation_publishes_no_partial_success() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "needle\n".repeat(1500)).unwrap();
        let polls = AtomicUsize::new(0);
        let out = run_grep_interactive(
            "needle".into(),
            dir.path().to_string_lossy().into_owned(),
            Some(2000),
            None,
            &|| polls.fetch_add(1, Ordering::SeqCst) >= 100,
        )
        .unwrap();
        assert!(out.cancelled);
        assert!(out.hits.is_empty());
        assert!(!out.truncated);
        assert_eq!(out.read_errors, 0);
        assert!(polls.load(Ordering::SeqCst) < 1500);
    }

    #[test]
    fn scanner_literal_smartcase_preserves_spaces_and_metacharacters() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("a.txt"),
            "A.B\naXb\n left right \nleft right\n",
        )
        .unwrap();
        let root = dir.path().to_string_lossy().into_owned();
        for (query, expected) in [("a.b", vec![1]), ("A.b", vec![]), (" left right ", vec![3])] {
            let out =
                run_grep_interactive(query.into(), root.clone(), None, None, &|| false).unwrap();
            assert_eq!(
                out.hits.iter().map(|hit| hit.line).collect::<Vec<_>>(),
                expected
            );
        }
        assert_eq!(
            run_grep_interactive("  \t".into(), root, None, None, &|| false)
                .err()
                .unwrap(),
            "INVALID_QUERY"
        );
    }

    #[test]
    fn scanner_no_hit_long_file_cancels_during_official_matcher_reads() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), vec![b'x'; 2 * 1024 * 1024]).unwrap();
        let polls = AtomicUsize::new(0);
        let out = run_grep_interactive(
            "needle".into(),
            dir.path().to_string_lossy().into_owned(),
            None,
            None,
            &|| polls.fetch_add(1, Ordering::SeqCst) >= 70,
        )
        .unwrap();
        assert!(out.cancelled);
        assert!(out.hits.is_empty());
        assert_eq!(out.read_errors, 0);
        assert!(polls.load(Ordering::SeqCst) < 100);
    }

    #[test]
    fn scanner_unicode_smartcase_ranges_come_from_the_same_matcher() {
        let out = scan_json("𠮷KkK\r\n".as_bytes(), "k");
        assert_eq!(
            out["hits"][0]["ranges"],
            serde_json::json!([[2, 3], [3, 4], [4, 5]])
        );
    }

    #[test]
    fn scanner_cr_literal_matches_original_line_and_clips_display_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().into_owned();
        std::fs::write(dir.path().join("a.txt"), b"needle\r\n").unwrap();
        let out = run_grep_interactive_authorized(
            "needle\r".into(),
            root.clone(),
            None,
            None,
            &|| false,
            &|_| true,
        )
        .unwrap();
        assert_eq!(out.hits.len(), 1);
        assert_eq!(out.hits[0].line, 1);
        assert_eq!(out.hits[0].text, "needle");
        assert_eq!(out.hits[0].ranges, vec![[0, 6]]);
        assert!(!out.hits[0].preview_truncated);
        assert_eq!(out.files_scanned, 1);
        assert!(!out.cancelled);
        assert!(!out.truncated);
        assert!(!out.incomplete);
        assert_eq!(out.read_errors, 0);
        std::fs::write(dir.path().join("a.txt"), b"needle\n").unwrap();
        let out = run_grep_interactive_authorized(
            "needle\r".into(),
            root.clone(),
            None,
            None,
            &|| false,
            &|_| true,
        )
        .unwrap();
        assert!(out.hits.is_empty());
        assert!(!out.incomplete);
        assert_eq!(out.read_errors, 0);
        assert_eq!(
            run_grep_interactive_authorized("\r".into(), root, None, None, &|| false, &|_| true)
                .err()
                .unwrap(),
            "INVALID_QUERY"
        );
    }

    #[test]
    fn escape_literal_escapes_regex_meta() {
        assert_eq!(escape_literal("a.b(c)"), "a\\.b\\(c\\)");
        assert_eq!(escape_literal("plain text"), "plain text");
    }

    #[test]
    fn search_tree_respects_cancellation() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "hello\nfind me here\n").unwrap();
        let matcher = RegexMatcherBuilder::new().build("find").unwrap();
        let ws = WorkspaceEnv::from_option(None);
        let root_display = dir.path().to_string_lossy().to_string();
        let safe_root = SearchRoot::open(dir.path(), |_| true).unwrap();

        let live = search_tree(
            dir.path(),
            &root_display,
            &ws,
            &matcher,
            &None,
            100,
            &|| false,
            &safe_root,
            false,
        );
        assert_eq!(live.hits.len(), 1, "uncancelled search finds the match");

        let stopped = search_tree(
            dir.path(),
            &root_display,
            &ws,
            &matcher,
            &None,
            100,
            &|| true,
            &safe_root,
            false,
        );
        assert!(stopped.hits.is_empty(), "cancelled search yields nothing");
    }

    #[test]
    fn a_walk_stops_soon_after_it_is_superseded_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..400 {
            std::fs::write(dir.path().join(format!("f{i}.txt")), "needle\n").unwrap();
        }
        let matcher = RegexMatcherBuilder::new().build("needle").unwrap();
        let ws = WorkspaceEnv::from_option(None);
        let root_display = dir.path().to_string_lossy().to_string();
        let safe_root = SearchRoot::open(dir.path(), |_| true).unwrap();
        let polls = AtomicUsize::new(0);
        let cancel = || polls.fetch_add(1, Ordering::SeqCst) >= 20;

        let out = search_tree(
            dir.path(),
            &root_display,
            &ws,
            &matcher,
            &None,
            2000,
            &cancel,
            &safe_root,
            false,
        );
        assert!(out.cancelled);
        assert!(
            out.files_scanned < 100,
            "kept scanning after cancellation: {}",
            out.files_scanned
        );
    }

    #[test]
    fn interactive_search_reports_not_cancelled_when_it_runs_to_completion() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "Find Me\n").unwrap();
        let out = run_grep_interactive(
            "find me".into(),
            dir.path().to_string_lossy().into_owned(),
            None,
            None,
            &|| false,
        )
        .unwrap();
        assert!(!out.cancelled);
        assert_eq!(
            out.hits.len(),
            1,
            "smart-case: lowercase query matches any case"
        );
    }
}
