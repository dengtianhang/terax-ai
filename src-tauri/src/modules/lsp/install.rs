use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::io::AsyncWriteExt;

use crate::modules::{
    net::ensure_crypto_provider,
    proc::{capture, hide_console},
};

use super::env;

#[derive(Clone, Copy)]
pub(super) struct NpmServer {
    pub(super) command: &'static str,
    directory: &'static str,
    package: &'static str,
}

pub(super) const PYRIGHT: NpmServer = NpmServer {
    command: "pyright-langserver",
    directory: "pyright",
    package: "pyright",
};
pub(super) const BASH: NpmServer = NpmServer {
    command: "bash-language-server",
    directory: "bash-language-server",
    package: "bash-language-server@5.8.1",
};

pub(super) fn npm_server(command: &str) -> Option<NpmServer> {
    [PYRIGHT, BASH]
        .into_iter()
        .find(|server| server.command == command)
}

const READY_FILE: &str = ".terax-installed";
const LOCK_FILE: &str = ".terax-install.lock";
const INSTALL_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, serde::Serialize)]
#[serde(tag = "code", content = "detail", rename_all = "snake_case")]
pub enum InstallError {
    NpmMissing,
    JavaRequired,
    InProgress,
    TimedOut,
    Failed(String),
}

impl From<std::io::Error> for InstallError {
    fn from(error: std::io::Error) -> Self {
        Self::Failed(error.to_string())
    }
}

pub(super) fn http_error(error: reqwest::Error) -> InstallError {
    if error.is_timeout() {
        InstallError::TimedOut
    } else {
        InstallError::Failed(error.to_string())
    }
}

pub(super) fn https_client(timeout: Duration) -> Result<reqwest::Client, InstallError> {
    ensure_crypto_provider();
    reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(timeout)
        .build()
        .map_err(http_error)
}

pub(super) async fn download_archive(
    client: &reqwest::Client,
    url: &str,
    sha256: &str,
    max_bytes: u64,
    path: &Path,
) -> Result<(), InstallError> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(http_error)?;
    let mut file = tokio::fs::File::create(path).await?;
    let mut size = 0;
    let mut hash = Sha256::new();
    while let Some(chunk) = response.chunk().await.map_err(http_error)? {
        size += chunk.len() as u64;
        if size > max_bytes {
            return Err(InstallError::Failed(
                "Download exceeds the size limit".into(),
            ));
        }
        hash.update(&chunk);
        file.write_all(&chunk).await?;
    }
    if !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(sha256) {
        return Err(InstallError::Failed("SHA-256 checksum mismatch".into()));
    }
    file.flush().await?;
    Ok(())
}

pub(super) fn lock_directory(dir: &Path) -> Result<fs::File, InstallError> {
    fs::create_dir_all(dir)?;
    let file = fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join(LOCK_FILE))?;
    file.try_lock().map_err(|error| match error {
        fs::TryLockError::WouldBlock => InstallError::InProgress,
        fs::TryLockError::Error(error) => error.into(),
    })?;
    Ok(file)
}

pub(super) fn npm_server_dir(app: &AppHandle, server: NpmServer) -> tauri::Result<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()?
        .join("lsp")
        .join(server.directory))
}

fn npm_binary(dir: &Path, server: NpmServer) -> PathBuf {
    let binary = dir.join("node_modules").join(".bin").join(server.command);
    if cfg!(windows) {
        binary.with_extension("cmd")
    } else {
        binary
    }
}

pub(super) fn installed_npm_server(dir: &Path, server: NpmServer) -> Option<PathBuf> {
    let binary = npm_binary(dir, server);
    (dir.join(READY_FILE).is_file() && binary.is_file()).then_some(binary)
}

pub(super) fn install_npm_server(
    dir: &Path,
    server: NpmServer,
    npm: Option<&Path>,
) -> Result<(), InstallError> {
    if installed_npm_server(dir, server).is_some() {
        return Ok(());
    }
    let npm = npm.ok_or(InstallError::NpmMissing)?;
    // Independent Terax windows use the same installation directory.
    let _lock = lock_directory(dir)?;
    if installed_npm_server(dir, server).is_some() {
        return Ok(());
    }

    let ready = dir.join(READY_FILE);
    if let Err(error) = fs::remove_file(&ready) {
        if error.kind() != std::io::ErrorKind::NotFound {
            return Err(error.into());
        }
    }

    let mut cmd = Command::new(npm);
    cmd.args([
        "install",
        "--no-global",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
    ]);
    if server.command == BASH.command {
        cmd.arg("--engine-strict");
    }
    cmd.arg("--prefix")
        .arg(dir)
        .arg(server.package)
        .current_dir(dir)
        .envs(env::server_env_overlay())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);

    let limits = capture::Limits {
        stdout: 0,
        stderr: 4096,
        stop_on_stdout_cap: false,
    };
    #[cfg(windows)]
    let output = capture::run_initialized(&mut cmd, INSTALL_TIMEOUT, limits, |child| {
        Ok(crate::modules::proc::job::ProcessJob::create_for(child.id()).ok())
    });
    #[cfg(not(windows))]
    let output = capture::run(&mut cmd, INSTALL_TIMEOUT, limits);
    let output = output?;
    if output.timed_out {
        return Err(InstallError::TimedOut);
    }
    if output.exit_code != Some(0) {
        return Err(InstallError::Failed(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    if !npm_binary(dir, server).is_file() {
        return Err(InstallError::Failed(format!(
            "{} missing after npm install",
            server.command
        )));
    }
    // Publish only after npm has finished, so detection ignores partial installs.
    fs::write(ready, []).map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_completed_installs_are_discoverable() {
        let dir = tempfile::tempdir().unwrap();
        for server in [PYRIGHT, BASH] {
            let server_dir = dir.path().join(server.directory);
            let binary = npm_binary(&server_dir, server);
            fs::create_dir_all(binary.parent().unwrap()).unwrap();
            fs::write(&binary, "").unwrap();
            assert_eq!(installed_npm_server(&server_dir, server), None);
            fs::write(server_dir.join(READY_FILE), "").unwrap();
            assert_eq!(installed_npm_server(&server_dir, server), Some(binary));
            assert!(install_npm_server(&server_dir, server, None).is_ok());
        }
    }

    #[test]
    fn missing_npm_leaves_the_install_directory_untouched() {
        let parent = tempfile::tempdir().unwrap();
        let dir = parent.path().join("pyright");
        assert!(matches!(
            install_npm_server(&dir, PYRIGHT, None),
            Err(InstallError::NpmMissing)
        ));
        assert!(!dir.exists());
    }

    #[test]
    fn an_install_in_another_window_holds_the_directory_lock() {
        let dir = tempfile::tempdir().unwrap();
        let lock = fs::File::create(dir.path().join(LOCK_FILE)).unwrap();
        lock.lock().unwrap();
        assert!(matches!(
            install_npm_server(dir.path(), BASH, Some(Path::new("npm"))),
            Err(InstallError::InProgress)
        ));
        assert!(!dir.path().join(READY_FILE).exists());
    }
}
