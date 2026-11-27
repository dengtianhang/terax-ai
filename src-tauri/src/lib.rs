pub mod modules;

#[cfg(target_os = "macos")]
use modules::app_menu;
use modules::{
    agent, control, fs, git, history, lsp, net, pty, secrets, shell, vibrancy, workspace,
};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder};
#[cfg(any(windows, target_os = "macos"))]
use tauri::WindowEvent;
#[cfg(windows)]
use tauri_plugin_window_state::AppHandleExt;
use tauri_plugin_window_state::StateFlags;

/// Drained on first read so HMR / re-mounts can't replay the launch dir.
#[derive(Default)]
struct LaunchDir(Mutex<Option<String>>, bool);

/// Drained on first read so HMR / re-mounts can't replay the launch files.
#[derive(Default)]
struct LaunchFiles(Mutex<Vec<String>>);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LaunchDirectory {
    dir: Option<String>,
    temporary_window: bool,
}

#[tauri::command]
fn get_launch_dir(state: State<'_, LaunchDir>) -> LaunchDirectory {
    LaunchDirectory {
        dir: state.0.lock().expect("LaunchDir mutex poisoned").take(),
        temporary_window: state.1,
    }
}

#[tauri::command]
fn get_launch_files(state: State<'_, LaunchFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().expect("LaunchFiles mutex poisoned"))
}

enum LaunchEntry {
    Dir(PathBuf),
    File(PathBuf),
}

#[derive(Default, Debug, PartialEq)]
struct LaunchTarget {
    dir: Option<String>,
    files: Vec<String>,
    explicit_directory: bool,
}

/// First dir arg (else the first file's parent) becomes the workspace; every
/// file arg is opened. Kept free of fs/env access so it stays unit-testable.
fn resolve_launch_target(entries: Vec<LaunchEntry>) -> LaunchTarget {
    let mut dir = None;
    let mut first_parent = None;
    let mut files = Vec::new();
    for entry in entries {
        match entry {
            LaunchEntry::Dir(path) => {
                if dir.is_none() {
                    dir = Some(fs::to_canon(&path));
                }
            }
            LaunchEntry::File(path) => {
                if files.is_empty() {
                    first_parent = path.parent().map(fs::to_canon);
                }
                files.push(fs::to_canon(&path));
            }
        }
    }
    let explicit_directory = dir.is_some();
    LaunchTarget { dir: dir.or(first_parent), files, explicit_directory }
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

const NEW_WORKSPACE_WINDOW_ARG: &str = "--new-workspace-window";
const WORKSPACE_WINDOW_PLACEMENT: &str = "TERAX_WORKSPACE_WINDOW_PLACEMENT";
const WINDOW_STATE_FLAGS: StateFlags = StateFlags::all().difference(StateFlags::VISIBLE);

#[derive(serde::Serialize, serde::Deserialize)]
struct WindowPlacement {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

impl WindowPlacement {
    fn read(window: &tauri::WebviewWindow) -> Option<Self> {
        let position = window.outer_position().ok()?;
        let size = window.inner_size().ok()?;
        Some(Self {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized: window.is_maximized().ok()?,
        })
    }

    fn apply(&self, window: &tauri::WebviewWindow) {
        let _ = window.set_position(PhysicalPosition::new(self.x, self.y));
        let _ = window.set_size(PhysicalSize::new(self.width, self.height));
        if self.maximized {
            let _ = window.maximize();
        }
    }
}

#[tauri::command]
async fn open_workspace_window(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let app = window.app_handle().clone();
    let placement = WindowPlacement::read(&window)
        .and_then(|bounds| serde_json::to_string(&bounds).ok());
    fs::blocking(move || {
        let path = PathBuf::from(path);
        if !path.is_absolute() {
            return Err("Expected an absolute workspace directory".into());
        }
        let path = path.canonicalize().map_err(|error| error.to_string())?;
        if !path.is_dir() || !app.state::<workspace::WorkspaceRegistry>().is_authorized(&path) {
            return Err("Workspace directory is unavailable".into());
        }
        let executable = std::env::current_exe().map_err(|error| error.to_string())?;
        let mut command = std::process::Command::new(executable);
        command.arg(NEW_WORKSPACE_WINDOW_ARG).arg(&path).current_dir(path);
        if let Some(placement) = placement {
            command.env(WORKSPACE_WINDOW_PLACEMENT, placement);
        }
        command.spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }).await
}

#[cfg(any(test, windows))]
fn center_in_work_area(origin: i32, area: u32, window: u32) -> i32 {
    origin.saturating_add((area.saturating_sub(window) / 2) as i32)
}

#[cfg(windows)]
fn center_on_monitor(window: &tauri::WebviewWindow, monitor: &tauri::window::Monitor) {
    let Ok(size) = window.outer_size() else { return };
    let area = monitor.work_area();
    let scale = monitor.scale_factor() / window.scale_factor().unwrap_or(monitor.scale_factor());
    let _ = window.set_position(PhysicalPosition::new(
        center_in_work_area(area.position.x, area.size.width, (f64::from(size.width) * scale).round() as u32),
        center_in_work_area(area.position.y, area.size.height, (f64::from(size.height) * scale).round() as u32),
    ));
}

#[cfg(windows)]
fn place_settings(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    if let Some(monitor) = app.get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
    {
        center_on_monitor(window, &monitor);
    }
}

#[cfg(windows)]
fn center_after_restore(main: &tauri::WebviewWindow) {
    let window = main.clone();
    let last_monitor = Mutex::new(None);
    main.on_window_event(move |event| {
        if !matches!(event, WindowEvent::Resized(_) | WindowEvent::Moved(_)) { return; }
        let Ok(maximized) = window.is_maximized() else { return };
        if maximized {
            if let Ok(Some(monitor)) = window.current_monitor() {
                *last_monitor.lock().unwrap() = Some(monitor);
            }
        } else if matches!(event, WindowEvent::Resized(_)) {
            let monitor = last_monitor.lock().unwrap().take();
            if let Some(monitor) = monitor {
                center_on_monitor(&window, &monitor);
            }
        }
    });
}

#[cfg(windows)]
fn persist_window_bounds(main: &tauri::WebviewWindow) {
    let app = main.app_handle().clone();
    let pending = Mutex::new(None::<tauri::async_runtime::JoinHandle<()>>);
    main.on_window_event(move |event| {
        if !matches!(
            event,
            WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::CloseRequested { .. }
        ) {
            return;
        }
        let mut pending = pending.lock().unwrap();
        if let Some(previous) = pending.take() {
            previous.abort();
        }
        if matches!(event, WindowEvent::CloseRequested { .. }) {
            let _ = app.save_window_state(WINDOW_STATE_FLAGS);
        } else {
            let app = app.clone();
            *pending = Some(tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(160)).await;
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let _ = handle.save_window_state(WINDOW_STATE_FLAGS);
                });
            }));
        }
    });
}

#[tauri::command]
async fn open_settings_window(app: tauri::AppHandle, tab: Option<String>) -> Result<(), String> {
    let url_path = match tab.as_deref() {
        Some(t) if !t.is_empty() => format!("settings.html?tab={}", t),
        _ => "settings.html".to_string(),
    };

    if let Some(window) = app.get_webview_window("settings") {
        #[cfg(target_os = "linux")]
        let _ = window.set_always_on_top(true);
        #[cfg(windows)]
        place_settings(&app, &window);
        let _ = window.show();
        let _ = window.set_focus();
        if let Some(t) = tab.as_deref().filter(|s| !s.is_empty()) {
            // emit() serializes via JSON — no string-escape footgun, unlike
            // eval() with format!(). Frontend listens via Tauri event API.
            let _ = window.emit("terax:settings-tab", t);
        }
        return Ok(());
    }

    let builder = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App(url_path.into()))
        .title("Settings")
        .inner_size(900.0, 700.0)
        .min_inner_size(820.0, 620.0)
        .resizable(true)
        .visible(false)
        .always_on_top(cfg!(target_os = "linux"));

    // A normal-level child stays above Terax but recedes with the app on macOS.
    // Never combine the macOS parent with always_on_top; that breaks WebView
    // compositing and can hide Settings behind the main window (#33, #957).
    let builder = if let Some(main) = app.get_webview_window("main") {
        builder.parent(&main).map_err(|e| e.to_string())?
    } else {
        builder
    };

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    // On Linux/Windows we render our own titlebar, so drop native chrome
    // and make the window transparent.
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let builder = builder.decorations(false).transparent(true);

    let window = builder.build().map_err(|e| e.to_string())?;

    #[cfg(windows)]
    {
        place_settings(&app, &window);
        if let Some(main) = app.get_webview_window("main") {
            window.on_window_event(move |event| match event {
                WindowEvent::Focused(true) => {
                    let _ = main.set_enabled(false);
                }
                WindowEvent::Destroyed => {
                    let _ = main.set_enabled(true);
                    let _ = main.set_focus();
                }
                _ => {}
            });
        }
    }

    // Some Linux compositors (GNOME/Mutter with CSD-by-default) ignore the
    // builder-time decorations flag — re-assert it after realize.
    #[cfg(target_os = "linux")]
    {
        let _ = window.set_decorations(false);
    }

    #[cfg(target_os = "macos")]
    if let Some(main) = app.get_webview_window("main") {
        if let (Ok(main_pos), Ok(main_size), Ok(settings_size)) = (
            main.outer_position(),
            main.outer_size(),
            window.outer_size(),
        ) {
            let x = main_pos.x
                + ((main_size.width as i32).saturating_sub(settings_size.width as i32)) / 2;
            let y = main_pos.y
                + ((main_size.height as i32).saturating_sub(settings_size.height as i32)) / 2;
            let _ = window.set_position(PhysicalPosition::new(x, y));
        } else {
            let _ = window.center();
        }
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().collect();
        if args.get(1).map(String::as_str) == Some("__terax_notify") {
            use std::io::Write;
            // Attaching to the terminal can replace the runner's stdout handle.
            let mut out = std::io::stdout();
            let _ = out.write_all(b"{}");
            let _ = out.flush();
            if let (Some(agent), Some(event)) = (args.get(2), args.get(3)) {
                agent::emit_conout_marker(agent, event);
            }
            std::process::exit(0);
        }
    }

    modules::runtime::install();

    let application = tauri::generate_context!();
    let launch = parse_launch_target();
    let temporary_window = std::env::args().any(|arg| arg == NEW_WORKSPACE_WINDOW_ARG);
    let placement = temporary_window
        .then(|| std::env::var(WORKSPACE_WINDOW_PLACEMENT).ok())
        .flatten()
        .and_then(|value| serde_json::from_str::<WindowPlacement>(&value).ok());
    #[cfg(not(target_os = "macos"))]
    if !temporary_window && !launch.explicit_directory
        && control::file_launch::forward(&application.config().identifier, &launch.files)
    {
        return;
    }
    let cli_dir = launch.dir.clone();
    workspace::init_launch_cwd(cli_dir.as_deref());
    let project_dir = cli_dir.clone().or_else(|| workspace::project_launch_cwd().map(fs::to_canon));
    let control_state = control::ControlState::default();
    #[cfg(not(target_os = "macos"))]
    match control::file_launch::reuse_workspace(
        &application.config().identifier,
        project_dir.as_deref(),
        &launch.files,
    ) {
        control::file_launch::WorkspaceStart::Reuse => return,
        control::file_launch::WorkspaceStart::Start(lock) => control_state.hold_launch_lock(lock),
    }
    // Keep one writer for the shared Spaces store while other projects open.
    #[cfg(not(target_os = "macos"))]
    let (temporary_window, _workspace_store_lock) = if temporary_window {
        (true, None)
    } else {
        match control::file_launch::lock_workspace_store(&application.config().identifier) {
            Ok(lock) => (lock.is_none(), lock),
            Err(error) => {
                log::warn!("could not coordinate workspace persistence: {error}");
                (false, None)
            }
        }
    };
    let control_for_setup = control_state.clone();

    let builder = tauri::Builder::default()
        .append_invoke_initialization_script(fs::search_session::PAGE_INIT);
    let builder = builder.plugin(tauri_plugin_clipboard_manager::init());
    let builder = if temporary_window {
        builder
    } else {
        builder.plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(WINDOW_STATE_FLAGS)
                .with_filter(|label| label == "main")
                .build(),
        )
    };
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(app_menu::build)
        .on_menu_event(app_menu::handle_event);
    builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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
        // One async scheme multiplexes every terminal's output; see pty/hub.rs.
        .register_asynchronous_uri_scheme_protocol("terax-pty", pty::stream_protocol)
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                if let Some(state) = webview.try_state::<net::AiStreamState>() {
                    state.cancel_window(webview.window().label());
                }
                if let Some(state) = webview.try_state::<pty::PtyState>() {
                    state.reset_webview(webview.label());
                }
                if let Some(state) = webview.try_state::<fs::search_session::SearchSessions>() {
                    state.started(webview.window().label());
                }
            }
        })
        .setup(move |_app| {
            #[cfg(feature = "bench")]
            modules::bench::guard(_app.handle())?;
            #[cfg(target_os = "macos")]
            modules::window_presentation::macos::install(_app.handle());
            if let Err(error) = control::start(_app.handle().clone(), control_for_setup.clone(), !temporary_window) {
                log::warn!("could not start Terax control server: {error}");
                #[cfg(not(target_os = "macos"))]
                control_for_setup.release_launch_lock();
            }
            if let Some(main) = _app.get_webview_window("main") {
                if let Some(placement) = placement.as_ref() {
                    placement.apply(&main);
                }
                #[cfg(windows)]
                if !temporary_window {
                    center_after_restore(&main);
                    persist_window_bounds(&main);
                }
            }
            #[cfg(target_os = "macos")]
            if let Some(main) = _app.get_webview_window("main") {
                let handle = _app.handle().clone();
                main.on_window_event(move |event| {
                    // CloseRequested can be cancelled by the frontend guard.
                    if matches!(event, WindowEvent::Destroyed) {
                        if let Some(settings) = handle.get_webview_window("settings") {
                            let _ = settings.destroy();
                        }
                    }
                });
            }
            Ok(())
        })
        .manage(pty::PtyState::default())
        .manage(net::AiStreamState::default())
        .manage(modules::ai_sessions::SessionFilesState::default())
        .manage(modules::recent_directories::RecentDirectoriesState::default())
        .manage(modules::window_presentation::WindowPresentationState::default())
        .manage(control_state)
        .manage(shell::ShellState::default())
        .manage(secrets::SecretsState::default())
        .manage(fs::watch::FsWatchState::default())
        .manage(history::HistoryState::default())
        .manage(lsp::LspState::default())
        .manage(fs::supersede::Supersede::default())
        .manage(fs::search_session::SearchSessions::default())
        .manage(fs::index::FileIndexState::default())
        .manage({
            let registry = workspace::WorkspaceRegistry::default();
            workspace::bootstrap_registry(&registry);
            if let Some(ref launch_dir) = cli_dir {
                let _ = registry.authorize(launch_dir);
            }
            registry
        })
        .manage(LaunchDir(Mutex::new(project_dir), temporary_window))
        .manage(LaunchFiles(Mutex::new(launch.files)))
        .invoke_handler(tauri::generate_handler![
            pty::pty_open,
            pty::pty_write,
            pty::pty_stream_open,
            pty::pty_set_presentation,
            pty::pty_diagnostics,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_close_all,
            pty::pty_has_foreground_process,
            pty::pty_has_foreground_job,
            pty::pty_shell_name,
            pty::pty_list_shells,
            fs::tree::list_subdirs,
            fs::tree::fs_read_dir,
            fs::tree::fs_pick_directory,
            fs::file::fs_read_file,
            fs::file::fs_read_binary,
            fs::file::fs_write_file,
            fs::file::fs_stat,
            fs::file::fs_canonicalize,
            fs::mutate::fs_create_file,
            fs::mutate::fs_create_dir,
            fs::mutate::fs_rename,
            fs::mutate::fs_move,
            fs::mutate::fs_delete,
            fs::mutate::fs_delete_batch,
            fs::copy::fs_copy,
            fs::clipboard::fs_clipboard_paths,
            fs::watch::fs_watch_add,
            fs::watch::fs_watch_remove,
            lsp::lsp_detect,
            lsp::lsp_install_pyright,
            lsp::lsp_install_bash,
            lsp::lsp_install_jdtls,
            lsp::lsp_jdtls_runtime_version,
            lsp::lsp_jdk_catalog,
            lsp::lsp_installed_jdks,
            lsp::lsp_install_jdk,
            lsp::lsp_host_pid,
            lsp::lsp_resolve_root,
            lsp::lsp_spawn,
            lsp::lsp_send,
            lsp::lsp_kill,
            fs::search::fs_search,
            fs::search::fs_list_files,
            fs::grep::fs_grep,
            fs::grep::fs_grep_interactive,
            fs::search_session::fs_grep_cancel,
            fs::search_session::fs_search_page_init,
            fs::search_session::fs_search_page_confirm,
            fs::grep::fs_glob,
            git::commands::git_resolve_repo,
            git::commands::git_panel_snapshot,
            git::commands::git_repositories_snapshot,
            git::commands::git_status,
            git::commands::git_diff,
            git::commands::git_diff_content,
            git::commands::git_restore_diff_chunk,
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
            workspace::ipc::wsl_home,
            workspace::workspace_authorize,
            workspace::workspace_current_dir,
            modules::recent_directories::recent_directories_read,
            modules::recent_directories::recent_directories_write,
            modules::mermaid::render_markdown_mermaid,
            control::control_frontend_ready,
            control::control_respond,
            get_launch_dir,
            get_launch_files,
            open_workspace_window,
            open_settings_window,
            agent::agent_enable_hooks,
            agent::agent_hooks_status,
            secrets::secrets_get,
            secrets::secrets_set,
            secrets::secrets_delete,
            secrets::secrets_get_all,
            net::lm_ping,
            net::ai_http_stream,
            net::ai_http_cancel,
            net::ai_http_ack,
            modules::ai_sessions::ai_session_load,
            modules::ai_sessions::ai_session_save,
            modules::ai_sessions::ai_session_delete,
            modules::ai_sessions::ai_session_finish_migration,
            modules::ai_sessions::ai_session_prune_backup,
            history::history_suggest,
            history::history_commands,
            history::history_record,
            history::history_list,
            vibrancy::window_backdrop_kind,
            vibrancy::window_set_backdrop,
            modules::window_presentation::window_presentation_state,
            #[cfg(feature = "bench")]
            modules::bench::bench_config,
            #[cfg(feature = "bench")]
            modules::bench::bench_window,
            #[cfg(feature = "bench")]
            modules::bench::bench_exit,
        ])
        .build(application)
        .expect("error while building tauri application")
        .run(|app, event| {
            match event {
                tauri::RunEvent::WindowEvent { event: tauri::WindowEvent::Focused(true), .. } => {
                    if let Some(state) = app.try_state::<control::ControlState>() {
                        state.mark_window_focused();
                    }
                }
                tauri::RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::Destroyed,
                    ..
                } => {
                    if let Some(state) = app.try_state::<net::AiStreamState>() {
                        state.cancel_window(&label);
                    }
                    if let Some(state) = app.try_state::<pty::PtyState>() {
                        state.destroy_webview(&label);
                    }
                    if let Some(state) = app.try_state::<fs::search_session::SearchSessions>() {
                        state.destroyed(&label);
                    }
                }
                // Servers exit on stdin EOF, but destructors are not guaranteed
                // on process exit; kill explicitly.
                tauri::RunEvent::Exit => {
                    #[cfg(target_os = "macos")]
                    modules::window_presentation::macos::uninstall();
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
    use super::{center_in_work_area, resolve_launch_target, LaunchEntry, LaunchTarget};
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
        assert!(out.explicit_directory);
    }

    #[test]
    fn file_arg_opens_file_and_uses_parent_as_workspace() {
        let out = resolve_launch_target(vec![LaunchEntry::File(PathBuf::from(
            "/home/u/proj/main.rs",
        ))]);
        assert_eq!(out.dir.as_deref(), Some("/home/u/proj"));
        assert_eq!(out.files, vec!["/home/u/proj/main.rs".to_string()]);
        assert!(!out.explicit_directory);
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
            LaunchEntry::File(PathBuf::from("/other/x.rs")),
            LaunchEntry::Dir(PathBuf::from("/workspace")),
        ]);
        assert_eq!(out.dir.as_deref(), Some("/workspace"));
        assert_eq!(out.files, vec!["/other/x.rs".to_string()]);
    }

    #[test]
    fn center_respects_the_physical_work_area_including_negative_origins() {
        assert_eq!(center_in_work_area(-1920, 1920, 800), -1360);
        assert_eq!(center_in_work_area(50, 800, 900), 50);
    }
}
