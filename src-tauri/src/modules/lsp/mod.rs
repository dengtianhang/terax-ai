mod env;
mod framing;
mod install;
mod jdk;
mod jdtls;
mod session;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, RwLock};

use tauri::ipc::{Channel, Response};
use tauri::AppHandle;

use crate::modules::{
    fs::to_canon,
    workspace::{authorize_spawn_cwd, WorkspaceEnv, WorkspaceRegistry},
};
use session::LspSession;

pub struct LspState {
    sessions: RwLock<HashMap<u32, Arc<LspSession>>>,
    next_id: AtomicU32,
}

impl Default for LspState {
    fn default() -> Self {
        Self {
            sessions: RwLock::new(HashMap::new()),
            next_id: AtomicU32::new(1),
        }
    }
}

impl LspState {
    pub(super) fn take(&self, id: u32) -> Option<Arc<LspSession>> {
        self.sessions.write().unwrap().remove(&id)
    }

    pub fn kill_all(&self) {
        let drained: Vec<Arc<LspSession>> = self
            .sessions
            .write()
            .unwrap()
            .drain()
            .map(|(_, s)| s)
            .collect();
        for session in drained {
            session.kill();
        }
    }
}

#[tauri::command]
pub fn lsp_host_pid() -> u32 {
    std::process::id()
}

#[tauri::command]
pub async fn lsp_detect(app: AppHandle, command: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        resolve_server_binary(&app, &command).map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}

fn resolve_server_binary(app: &AppHandle, command: &str) -> Option<PathBuf> {
    env::resolve_binary(command).or_else(|| {
        let command = command.trim();
        if command == jdtls::COMMAND {
            return jdtls::installed_jar(&jdtls::home(app).ok()?);
        }
        let server = install::npm_server(command)?;
        install::installed_npm_server(&install::npm_server_dir(app, server).ok()?, server)
    })
}

#[tauri::command]
pub async fn lsp_install_pyright(app: AppHandle) -> Result<(), install::InstallError> {
    install_npm_lsp(app, install::PYRIGHT).await
}

#[tauri::command]
pub async fn lsp_install_bash(app: AppHandle) -> Result<(), install::InstallError> {
    install_npm_lsp(app, install::BASH).await
}

async fn install_npm_lsp(
    app: AppHandle,
    server: install::NpmServer,
) -> Result<(), install::InstallError> {
    use install::InstallError;

    tauri::async_runtime::spawn_blocking(move || {
        if resolve_server_binary(&app, server.command).is_some() {
            return Ok(());
        }
        let dir = install::npm_server_dir(&app, server)
            .map_err(|error| InstallError::Failed(error.to_string()))?;
        install::install_npm_server(&dir, server, env::resolve_binary("npm").as_deref())
    })
    .await
    .map_err(|e| InstallError::Failed(e.to_string()))?
}

#[tauri::command]
pub async fn lsp_install_jdtls(app: AppHandle) -> Result<(), install::InstallError> {
    let home =
        jdtls::home(&app).map_err(|error| install::InstallError::Failed(error.to_string()))?;
    jdtls::install(home, jdk::home(&app)?).await
}

#[tauri::command]
pub async fn lsp_jdtls_runtime_version(
    app: AppHandle,
) -> Result<Option<u32>, install::InstallError> {
    let dir = jdk::home(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        jdk::server_runtime(&dir).map(|(_, version)| version)
    })
    .await
    .map_err(|error| install::InstallError::Failed(error.to_string()))
}

#[tauri::command]
pub async fn lsp_jdk_catalog() -> Result<Vec<jdk::JdkVersion>, install::InstallError> {
    jdk::catalog().await
}

#[tauri::command]
pub async fn lsp_installed_jdks(
    app: AppHandle,
) -> Result<Vec<jdk::InstalledJdk>, install::InstallError> {
    let dir = jdk::home(&app)?;
    tauri::async_runtime::spawn_blocking(move || jdk::installed(&dir))
        .await
        .map_err(|error| install::InstallError::Failed(error.to_string()))
}

#[tauri::command]
pub async fn lsp_install_jdk(
    app: AppHandle,
    major: u32,
) -> Result<jdk::InstalledJdk, install::InstallError> {
    jdk::install(jdk::home(&app)?, major).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn lsp_spawn(
    app: tauri::AppHandle,
    state: tauri::State<'_, LspState>,
    registry: tauri::State<'_, WorkspaceRegistry>,
    command: String,
    args: Vec<String>,
    env: Option<HashMap<String, String>>,
    root: String,
    max_rss_mb: Option<u64>,
    workspace: Option<WorkspaceEnv>,
    on_message: Channel<Response>,
    on_exit: Channel<session::LspExit>,
) -> Result<u32, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    if workspace.is_wsl() {
        return Err("lsp: WSL workspaces are not supported yet".into());
    }
    let root = authorize_spawn_cwd(&registry, Some(root.as_str()), &workspace)?
        .ok_or("lsp: workspace root is required")?;

    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let spawn_log = format!("cmd={command} root={}", root.display());
    let session = tauri::async_runtime::spawn_blocking(move || {
        let binary = resolve_server_binary(&app, &command)
            .ok_or_else(|| format!("lsp: binary not found: {command}"))?;
        let (binary, args, workspace_data) = if command.trim() == jdtls::COMMAND {
            let home = jdtls::home(&app).map_err(|error| error.to_string())?;
            let jdks = jdk::home(&app).map_err(|error| format!("{error:?}"))?;
            jdtls::launch(&home, &jdks, &root, binary, args)?
        } else {
            (binary, args, None)
        };
        let extra_env = env.unwrap_or_default();
        session::spawn(
            id,
            app,
            &binary,
            &args,
            &extra_env,
            &root,
            max_rss_mb,
            on_message,
            on_exit,
            workspace_data,
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    state.sessions.write().unwrap().insert(id, session);
    // The server can die before this insert; the waiter's reap then ran with
    // the id absent. Re-check so a dead session isn't stranded in the map.
    let exited = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .map(|s| s.exited.load(Ordering::Acquire))
        .unwrap_or(false);
    if exited {
        state.take(id);
    }
    log::info!("lsp spawned id={id} {spawn_log}");
    Ok(id)
}

#[tauri::command]
pub async fn lsp_resolve_root(
    path: String,
    markers: Vec<String>,
    project_root: Option<String>,
    fallback_root: Option<String>,
) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        resolve_server_root(
            &path,
            &markers,
            project_root.as_deref(),
            fallback_root.as_deref(),
        )
    })
    .await
    .ok()
    .flatten()
}

fn resolve_server_root(
    path: &str,
    markers: &[String],
    project_root: Option<&str>,
    fallback_root: Option<&str>,
) -> Option<String> {
    let choose_project = |root: &str| explicit_project_root(Path::new(path), Path::new(root));
    if let Some(root) = project_root.and_then(choose_project) {
        return Some(to_canon(root));
    }
    let marked_root = resolve_root(path, markers);
    let Some(workspace) = fallback_root.and_then(choose_project) else {
        return marked_root;
    };
    marked_root
        .filter(|root| {
            std::fs::canonicalize(root).is_ok_and(|root| root.starts_with(&workspace))
        })
        .or_else(|| Some(to_canon(workspace)))
}

fn explicit_project_root(path: &Path, root: &Path) -> Option<PathBuf> {
    let root = std::fs::canonicalize(root).ok()?;
    if !root.is_dir()
        || root.parent().is_none()
        || dirs::home_dir()
            .and_then(|home| std::fs::canonicalize(home).ok())
            .is_some_and(|home| home.starts_with(&root))
        || !std::fs::canonicalize(path).ok()?.starts_with(&root)
    {
        return None;
    }
    Some(root)
}

// Stops below the home directory: a stray ~/package.json must not make a
// server index the entire home dir.
fn resolve_root(path: &str, markers: &[String]) -> Option<String> {
    let home = dirs::home_dir();
    let start = std::path::PathBuf::from(path);
    let mut dir = if start.is_dir() {
        start.as_path()
    } else {
        start.parent()?
    };
    loop {
        if home.as_deref() == Some(dir) {
            return None;
        }
        if markers.iter().any(|m| dir.join(m).exists()) {
            return Some(to_canon(dir));
        }
        dir = dir.parent()?;
    }
}

// Async so a stalled server with a full stdin pipe blocks a worker
// thread, never the main thread.
#[tauri::command]
pub async fn lsp_send(
    state: tauri::State<'_, LspState>,
    id: u32,
    message: String,
) -> Result<(), String> {
    let session = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| format!("lsp_send: unknown id={id}"))?;
    tauri::async_runtime::spawn_blocking(move || session.write_message(&message))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn lsp_kill(state: tauri::State<'_, LspState>, id: u32) {
    if let Some(session) = state.take(id) {
        session.kill();
        log::info!("lsp killed id={id}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_project_root_accepts_standalone_java_sources_within_the_open_folder() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("project");
        std::fs::create_dir(&root).unwrap();
        let source = root.join("Main.java");
        std::fs::write(&source, "").unwrap();
        assert_eq!(
            explicit_project_root(&source, &root),
            Some(std::fs::canonicalize(&root).unwrap())
        );
        let outside = fixture.path().join("Other.java");
        std::fs::write(&outside, "").unwrap();
        assert_eq!(explicit_project_root(&outside, &root), None);
    }

    #[test]
    fn resolve_root_finds_nearest_marker() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path().join("proj");
        let nested = root.join("src").join("deep");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(root.join("Cargo.toml"), "").unwrap();
        std::fs::write(nested.join("main.rs"), "").unwrap();

        let file = nested.join("main.rs").canonicalize().unwrap();
        let found = resolve_root(file.to_str().unwrap(), &["Cargo.toml".to_string()]);
        assert_eq!(found, Some(to_canon(root.canonicalize().unwrap())));
    }

    #[test]
    fn resolve_root_returns_none_without_marker() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let nested = tmp.path().join("a").join("b");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("f.rs"), "").unwrap();

        let found = resolve_root(
            nested.join("f.rs").to_str().unwrap(),
            &["Cargo.toml".to_string()],
        );
        assert_eq!(found, None);
    }

    #[test]
    fn scripts_use_the_open_workspace_only_when_a_marker_is_missing() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("project");
        let nested = root.join("scripts");
        std::fs::create_dir_all(&nested).unwrap();
        let root_arg = root.to_str().unwrap();
        let expected_root = Some(to_canon(root.canonicalize().unwrap()));
        let expected_nested = Some(to_canon(nested.canonicalize().unwrap()));
        for (name, marker) in [("main.py", "pyproject.toml"), ("run.sh", ".git")] {
            let script = nested.join(name);
            std::fs::write(&script, "").unwrap();
            let script = script.to_str().unwrap();
            let markers = [marker.to_owned()];
            assert_eq!(
                resolve_server_root(script, &markers, None, Some(root_arg)),
                expected_root,
            );

            let outside = fixture.path().join(name);
            std::fs::write(&outside, "").unwrap();
            assert_eq!(
                resolve_server_root(outside.to_str().unwrap(), &markers, None, Some(root_arg)),
                None,
            );
            std::fs::write(fixture.path().join(marker), "").unwrap();
            assert_eq!(
                resolve_server_root(script, &markers, None, Some(root_arg)),
                expected_root,
            );

            std::fs::write(nested.join(marker), "").unwrap();
            assert_eq!(
                resolve_server_root(script, &markers, None, Some(root_arg)),
                expected_nested,
            );
            assert_eq!(
                resolve_server_root(script, &markers, Some(root_arg), None),
                expected_root,
            );
        }
    }

    #[test]
    fn resolve_root_stops_at_home() {
        let home = dirs::home_dir().expect("home");
        let found = resolve_root(
            home.join("somefile.ts").to_str().unwrap(),
            &["nonexistent-marker-xyz".to_string()],
        );
        assert_eq!(found, None);
    }
}
