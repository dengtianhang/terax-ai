pub mod modules;

use modules::{
    agent, control, fs, git, history, lsp, net, pty, secrets, shell, vibrancy, workspace,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::async_runtime::spawn_blocking;
use tauri::{Emitter, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};
#[cfg(windows)]
use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER};

/// Drained on first read so HMR / re-mounts can't replay the launch dir.
#[derive(Default)]
struct LaunchDir(Mutex<Option<String>>);

/// Drained on first read so HMR / re-mounts can't replay the launch files.
#[derive(Default)]
struct LaunchFiles(Mutex<Vec<String>>);

#[derive(Default)]
struct WorkspaceLaunches(Mutex<HashMap<String, String>>);

#[tauri::command]
fn get_launch_dir(state: State<'_, LaunchDir>) -> Option<String> {
    state.0.lock().expect("LaunchDir mutex poisoned").take()
}

#[tauri::command]
fn get_launch_files(state: State<'_, LaunchFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().expect("LaunchFiles mutex poisoned"))
}

#[tauri::command]
async fn fs_pick_directory() -> Result<Option<String>, String> {
    let selected = spawn_blocking(|| rfd::FileDialog::new().set_title("选择工作目录").pick_folder())
        .await
        .map_err(|e| e.to_string())?;
    Ok(selected
        .and_then(|path| std::fs::canonicalize(path).ok())
        .map(|path| fs::to_canon(&path)))
}

enum LaunchEntry {
    Dir(PathBuf),
    File(PathBuf),
}

#[derive(Default, Debug, PartialEq)]
struct LaunchTarget {
    dir: Option<String>,
    files: Vec<String>,
}

/// First dir arg (else the first file's parent) becomes the workspace; every
/// file arg is opened. Kept free of fs/env access so it stays unit-testable.
fn resolve_launch_target(entries: Vec<LaunchEntry>) -> LaunchTarget {
    let mut dir = None;
    let mut files = Vec::new();
    for entry in entries {
        match entry {
            LaunchEntry::Dir(path) => {
                if dir.is_none() {
                    dir = Some(fs::to_canon(&path));
                }
            }
            LaunchEntry::File(path) => {
                if dir.is_none() {
                    dir = path.parent().map(fs::to_canon);
                }
                files.push(fs::to_canon(&path));
            }
        }
    }
    LaunchTarget { dir, files }
}

fn parse_launch_target() -> LaunchTarget {
    let entries = std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .filter_map(|arg| std::fs::canonicalize(arg).ok())
        .filter_map(|path| {
            let meta = std::fs::metadata(&path).ok()?;
            Some(if meta.is_dir() {
                LaunchEntry::Dir(path)
            } else {
                LaunchEntry::File(path)
            })
        })
        .collect();
    resolve_launch_target(entries)
}


#[tauri::command]
async fn open_workspace_window(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    path: String,
    launches: State<'_, WorkspaceLaunches>,
) -> Result<(), String> {
    let label = format!(
        "workspace-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos(),
    );
    launches
        .0
        .lock()
        .map_err(|_| "workspace launch state unavailable".to_string())?
        .insert(label.clone(), path);

    let main_position = window.outer_position().ok();
    let main_size = window.outer_size().ok();
    let main_maximized = window.is_maximized().unwrap_or(false);
    let new_window = WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App("index.html".into()),
    )
    .title("Terax")
    .inner_size(1100.0, 760.0)
    .min_inner_size(420.0, 280.0)
    .resizable(true)
    .transparent(true)
    .decorations(false)
    .build()
    .map_err(|error| error.to_string())?;

    if let Some(position) = main_position {
        let _ = new_window.set_position(position);
    }
    if let Some(size) = main_size {
        let _ = new_window.set_size(size);
    }
    if main_maximized {
        let _ = new_window.maximize();
    }
    let _ = new_window.show();
    Ok(())
}

#[tauri::command]
fn get_workspace_launch_dir(
    window: tauri::WebviewWindow,
    launches: State<'_, WorkspaceLaunches>,
) -> Option<String> {
    let label = window.label().to_string();
    let path = launches
        .0
        .lock()
        .ok()
        .and_then(|mut entries| entries.remove(&label));
    log::info!("workspace launch directory: label={label:?} path={path:?}");
    path
}

#[tauri::command]
async fn open_settings_window(app: tauri::AppHandle, tab: Option<String>) -> Result<(), String> {
    let url_path = match tab.as_deref() {
        Some(t) if !t.is_empty() => format!("settings.html?tab={}", t),
        _ => "settings.html".to_string(),
    };

    let main = app.get_webview_window("main");
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.show();
        let _ = window.set_always_on_top(false);
        if let Some(main) = &main {
            let _ = main.set_enabled(false);
            log::info!("settings existing: main_pos={:?} main_size={:?} main_monitor={:?} settings_pos={:?} settings_size={:?}", main.outer_position(), main.outer_size(), main.current_monitor().ok().flatten().map(|m| (m.position().clone(), m.size().clone(), m.work_area().clone())), window.outer_position(), window.outer_size());
            center_settings_window(main, &window);
        }
        let _ = window.set_focus();
        if let Some(t) = tab.as_deref().filter(|s| !s.is_empty()) {
            let _ = window.emit("terax:settings-tab", t);
        }
        return Ok(());
    }

    let builder = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App(url_path.into()))
        .title("Settings")
        .inner_size(900.0, 700.0)
        .min_inner_size(820.0, 620.0)
        .resizable(true)
        .visible(false);

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let builder = builder.decorations(false).transparent(true);

    let window = builder.build().map_err(|e| e.to_string())?;

    #[cfg(target_os = "linux")]
    {
        let _ = window.set_decorations(false);
    }

    if let Some(main) = &main {
        let _ = main.set_enabled(false);
    }
    let _ = window.show();
    if let Some(main) = &main {
            center_settings_window(main, &window);
    }

    let app_handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed) {
            if let Some(main) = app_handle.get_webview_window("main") {
                let _ = main.set_enabled(true);
                let _ = main.set_focus();
            }
        }
    });

    Ok(())
}

fn center_main_window(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        if let (Some(monitor), Ok(size)) = (window.current_monitor().ok().flatten(), window.outer_size()) {
            let area = monitor.work_area();
            let x = area.position.x + (area.size.width as i32 - size.width as i32) / 2;
            let y = area.position.y + (area.size.height as i32 - size.height as i32) / 2;
            let _ = window.set_position(PhysicalPosition::new(x, y));
            return;
        }
    }
    let _ = window.center();
}

fn center_settings_window(main: &tauri::WebviewWindow, settings: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        if let (Ok(main_hwnd), Ok(settings_hwnd), Ok(window_size)) =
            (main.hwnd(), settings.hwnd(), settings.outer_size())
        {
            unsafe {
                let monitor = MonitorFromWindow(main_hwnd.0, MONITOR_DEFAULTTONEAREST);
                if !monitor.is_null() {
                    let mut info = MONITORINFO::default();
                    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                    if GetMonitorInfoW(monitor, &mut info) != 0 {
                        let monitor_scale = main
                            .current_monitor()
                            .ok()
                            .flatten()
                            .map(|monitor| monitor.scale_factor())
                            .unwrap_or(1.0);
                        let window_scale = settings.scale_factor().unwrap_or(1.0);
                        let width = info.rcWork.right - info.rcWork.left;
                        let height = info.rcWork.bottom - info.rcWork.top;
                        let window_width = ((window_size.width as f64 * monitor_scale / window_scale).round()) as i32;
                        let window_height = ((window_size.height as f64 * monitor_scale / window_scale).round()) as i32;
                        let x = info.rcWork.left + (width - window_width) / 2;
                        let y = info.rcWork.top + (height - window_height) / 2;
                        let before = settings.outer_position();
                        let result = SetWindowPos(
                            settings_hwnd.0,
                            std::ptr::null_mut(),
                            x,
                            y,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                        );
                        let after = settings.outer_position();
                        let message = format!(
                            "settings recenter: monitor=({},{} {}x{}), outer={}x{}, monitor_scale={}, window_scale={}, target=({},{}), result={}, before={:?}, after={:?}",
                            info.rcWork.left,
                            info.rcWork.top,
                            width,
                            height,
                            window_size.width,
                            window_size.height,
                            monitor_scale,
                            window_scale,
                            x,
                            y,
                            result,
                            before,
                            after,
                        );
                        log::info!("{message}");
                        let _ = settings.eval(format!("console.info({:?})", message));
                        return;
                    }
                }
            }
        }
    }

    if let Some(monitor) = main.current_monitor().ok().flatten() {
        if let Ok(settings_size) = settings.outer_size() {
            let area = monitor.work_area();
            let x = area.position.x + (area.size.width as i32 - settings_size.width as i32) / 2;
            let y = area.position.y + (area.size.height as i32 - settings_size.height as i32) / 2;
            let _ = settings.set_position(PhysicalPosition::new(x, y));
            return;
        }
    }
    let _ = settings.center();
}
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().collect();
        if args.get(1).map(String::as_str) == Some("__terax_notify") {
            if let (Some(agent), Some(event)) = (args.get(2), args.get(3)) {
                agent::emit_conout_marker(agent, event);
            }
            use std::io::Write;
            let mut out = std::io::stdout();
            let _ = out.write_all(b"{}");
            let _ = out.flush();
            std::process::exit(0);
        }
    }

    let launch = parse_launch_target();
    if !launch.files.is_empty() && control::try_forward_open(&launch.files) {
        return;
    }
    let cli_dir = launch.dir.clone();
    workspace::init_launch_cwd(cli_dir.as_deref());
    let control_state = control::ControlState::default();
    let control_for_setup = control_state.clone();

    let builder = tauri::Builder::default();
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(tauri_plugin_clipboard_manager::init());
    builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Skip restoring VISIBLE — frontend calls window.show() after first
        // paint so the user never sees a transparent window-shadow flash on
        // Windows/Linux.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                .with_filter(|label| label == "main")
                .skip_initial_state("settings")
                .build(),
        )
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(tauri_plugin_log::log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .setup(move |_app| {
            if let Err(error) = control::start(_app.handle().clone(), control_for_setup.clone()) {
                log::warn!("could not start Terax control server: {error}");
            }
            if let Some(main) = _app.get_webview_window("main") {
                let was_maximized = Arc::new(Mutex::new(main.is_maximized().unwrap_or(false)));
                let state = Arc::clone(&was_maximized);
                let window = main.clone();
                let app_handle = _app.handle().clone();
                main.on_window_event(move |event| {
                    if matches!(event, WindowEvent::Focused(true)) {
                        control_for_setup.mark_active();
                    }
                    if !matches!(event, WindowEvent::Resized { .. } | WindowEvent::Moved { .. } | WindowEvent::CloseRequested { .. }) {
                        return;
                    }
                    let is_maximized = window.is_maximized().unwrap_or(false);
                    let Ok(mut previous) = state.lock() else {
                        return;
                    };
                    let restored = *previous && !is_maximized;
                    *previous = is_maximized;
                    drop(previous);
                    if restored {
                        let delayed_window = window.clone();
                        let delayed_app = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            std::thread::sleep(std::time::Duration::from_millis(120));
                            center_main_window(&delayed_window);
                            std::thread::sleep(std::time::Duration::from_millis(40));
                            let _ = delayed_app.save_window_state(
                                StateFlags::all() & !StateFlags::VISIBLE,
                            );
                        });
                    } else {
                        let _ = app_handle.save_window_state(
                            StateFlags::all() & !StateFlags::VISIBLE,
                        );
                    }
                });
            }
            Ok(())
        })
        .manage(pty::PtyState::default())
        .manage(control_state)
        .manage(shell::ShellState::default())
        .manage(secrets::SecretsState::default())
        .manage(fs::watch::FsWatchState::default())
        .manage(history::HistoryState::default())
        .manage(lsp::LspState::default())
        .manage(fs::grep::ContentSearchState::default())
        .manage({
            let registry = workspace::WorkspaceRegistry::default();
            workspace::bootstrap_registry(&registry);
            if let Some(ref launch_dir) = cli_dir {
                let _ = registry.authorize(launch_dir);
            }
            registry
        })
        .manage(LaunchDir(Mutex::new(cli_dir)))
        .manage(LaunchFiles(Mutex::new(launch.files)))
        .manage(WorkspaceLaunches::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_close_all,
            pty::pty_has_foreground_process,
            pty::pty_has_foreground_job,
            pty::pty_shell_name,
            pty::pty_list_shells,
            fs::tree::list_subdirs,
            fs::tree::fs_read_dir,
            fs::file::fs_read_file,
            fs::file::fs_read_binary,
            fs_pick_directory,
            fs::file::fs_write_file,
            fs::file::fs_stat,
            fs::file::fs_canonicalize,
            fs::mutate::fs_create_file,
            fs::mutate::fs_create_dir,
            fs::mutate::fs_rename,
            fs::mutate::fs_delete,
            fs::mutate::fs_copy,
            fs::watch::fs_watch_add,
            fs::watch::fs_watch_remove,
            lsp::lsp_detect,
            lsp::lsp_host_pid,
            lsp::lsp_resolve_root,
            lsp::lsp_spawn,
            lsp::lsp_send,
            lsp::lsp_kill,
            fs::search::fs_search,
            fs::search::fs_list_files,
            fs::grep::fs_grep,
            fs::grep::fs_grep_interactive,
            fs::grep::fs_glob,
            git::commands::git_resolve_repo,
            git::commands::git_panel_snapshot,
            git::commands::git_repositories_snapshot,
            git::commands::git_status,
            git::commands::git_diff,
            git::commands::git_diff_content,
            git::commands::git_stage,
            git::commands::git_unstage,
            git::commands::git_discard,
            git::commands::git_commit,
            git::commands::git_fetch,
            git::commands::git_pull_ff_only,
            git::commands::git_push,
            git::commands::git_log,
            git::commands::git_show_commit,
            git::commands::git_commit_files,
            git::commands::git_commit_file_diff,
            git::commands::git_remote_url,
            git::commands::git_list_branches,
            git::commands::git_checkout_branch,
            shell::shell_run_command,
            shell::shell_session_open,
            shell::shell_session_run,
            shell::shell_session_close,
            shell::shell_bg_spawn,
            shell::shell_bg_logs,
            shell::shell_bg_kill,
            shell::shell_bg_list,
            workspace::wsl_list_distros,
            workspace::wsl_default_distro,
            workspace::wsl_home,
            workspace::workspace_authorize,
            workspace::workspace_current_dir,
            control::control_frontend_ready,
            control::control_respond,
            get_launch_dir,
            get_launch_files,
            get_workspace_launch_dir,
            open_settings_window,
            open_workspace_window,
            agent::agent_enable_hooks,
            agent::agent_hooks_status,
            secrets::secrets_get,
            secrets::secrets_set,
            secrets::secrets_delete,
            secrets::secrets_get_all,
            net::lm_ping,
            net::ai_http_request,
            net::ai_http_stream,
            history::history_suggest,
            history::history_commands,
            history::history_record,
            history::history_list,
            vibrancy::window_backdrop_kind,
            vibrancy::window_set_backdrop,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            match event {
                // Servers exit on stdin EOF, but destructors are not guaranteed
                // on process exit; kill explicitly.
                tauri::RunEvent::Exit => {
                    if let Some(state) = app.try_state::<lsp::LspState>() {
                        state.kill_all();
                    }
                    if let Some(state) = app.try_state::<control::ControlState>() {
                        state.shutdown();
                    }
                }
                // macOS delivers "Open With" files here, not as argv (cold and
                // warm start, several at once). Seed the drain-once state and
                // emit; canonicalize so the /tmp -> /private/tmp symlink can't
                // defeat openFileTab's path dedupe against a CLI launch.
              #[cfg(target_os = "macos")]
                tauri::RunEvent::Opened { urls } => {
                    let entries = urls
                        .iter()
                        .filter_map(|u| u.to_file_path().ok())
                        .filter_map(|p| std::fs::canonicalize(p).ok())
                        .filter(|p| p.is_file())
                        .map(LaunchEntry::File)
                        .collect();
                    let target = resolve_launch_target(entries);
                    if target.files.is_empty() {
                        return;
                    }
                    if let Some(dir) = &target.dir {
                        if let Some(registry) = app.try_state::<workspace::WorkspaceRegistry>() {
                            let _ = registry.authorize(dir);
                        }
                        if let Some(state) = app.try_state::<LaunchDir>() {
                            *state.0.lock().expect("LaunchDir mutex poisoned") = Some(dir.clone());
                        }
                    }
                    if let Some(state) = app.try_state::<LaunchFiles>() {
                        *state.0.lock().expect("LaunchFiles mutex poisoned") = target.files.clone();
                    }
                    let _ = app.emit("terax:open-file", target.files);
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod launch_target_tests {
    use super::{resolve_launch_target, LaunchEntry, LaunchTarget};
    use std::collections::HashMap;
use std::path::PathBuf;

    #[test]
    fn no_entries_resolves_to_empty() {
        assert_eq!(resolve_launch_target(vec![]), LaunchTarget::default());
    }

    #[test]
    fn dir_arg_sets_workspace_and_opens_nothing() {
        let out = resolve_launch_target(vec![LaunchEntry::Dir(PathBuf::from("/home/u/proj"))]);
        assert_eq!(out.dir.as_deref(), Some("/home/u/proj"));
        assert!(out.files.is_empty());
    }

    #[test]
    fn file_arg_opens_file_and_uses_parent_as_workspace() {
        let out =
            resolve_launch_target(vec![LaunchEntry::File(PathBuf::from("/home/u/proj/main.rs"))]);
        assert_eq!(out.dir.as_deref(), Some("/home/u/proj"));
        assert_eq!(out.files, vec!["/home/u/proj/main.rs".to_string()]);
    }

    #[test]
    fn multiple_files_all_open_and_first_parent_wins() {
        let out = resolve_launch_target(vec![
            LaunchEntry::File(PathBuf::from("/a/one.txt")),
            LaunchEntry::File(PathBuf::from("/b/two.txt")),
        ]);
        assert_eq!(out.dir.as_deref(), Some("/a"));
        assert_eq!(
            out.files,
            vec!["/a/one.txt".to_string(), "/b/two.txt".to_string()]
        );
    }

    #[test]
    fn explicit_dir_takes_precedence_over_file_parent() {
        let out = resolve_launch_target(vec![
            LaunchEntry::Dir(PathBuf::from("/workspace")),
            LaunchEntry::File(PathBuf::from("/other/x.rs")),
        ]);
        assert_eq!(out.dir.as_deref(), Some("/workspace"));
        assert_eq!(out.files, vec!["/other/x.rs".to_string()]);
    }
}














