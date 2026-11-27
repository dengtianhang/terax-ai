use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::Duration;

use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tempfile::TempDir;

use super::{
    env,
    install::{download_archive, https_client, lock_directory, InstallError},
    jdk,
};

pub(super) const COMMAND: &str = "jdtls";
const RELEASE: &str = "1.61.0";
const RELEASE_URL: &str = "https://download.eclipse.org/jdtls/milestones/1.61.0/jdt-language-server-1.61.0-202609031315.tar.gz";
const RELEASE_SHA256: &str = "338e7e73d61836651ba2453919a0d34fa763eb4e7c03342092309bffb8934c64";
const MAX_DOWNLOAD_BYTES: u64 = 64 * 1024 * 1024;

pub(super) fn home(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_local_data_dir()?.join("lsp").join(COMMAND))
}

fn configuration(distribution: &Path) -> PathBuf {
    distribution.join(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", _) => "config_win",
        ("macos", "aarch64") => "config_mac_arm",
        ("macos", _) => "config_mac",
        ("linux", "aarch64") => "config_linux_arm",
        _ => "config_linux",
    })
}

fn launcher(distribution: &Path) -> Option<PathBuf> {
    if !configuration(distribution).join("config.ini").is_file() {
        return None;
    }
    fs::read_dir(distribution.join("plugins"))
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .find(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name.starts_with("org.eclipse.equinox.launcher_") && name.ends_with(".jar")
                })
                && path.is_file()
        })
}

pub(super) fn installed_jar(dir: &Path) -> Option<PathBuf> {
    launcher(&dir.join(RELEASE))
}

pub(super) async fn install(dir: PathBuf, jdks: PathBuf) -> Result<(), InstallError> {
    let Some((dir, stage, lock)) = tauri::async_runtime::spawn_blocking(move || {
        if env::resolve_binary(COMMAND).is_some() {
            return Ok(None);
        }
        jdk::server_runtime(&jdks).ok_or(InstallError::JavaRequired)?;
        let lock = lock_directory(&dir)?;
        if installed_jar(&dir).is_some() {
            return Ok(None);
        }
        let stage = tempfile::Builder::new()
            .prefix(".install-")
            .tempdir_in(&dir)?;
        Ok::<_, InstallError>(Some((dir, stage, lock)))
    })
    .await
    .map_err(|error| InstallError::Failed(error.to_string()))??
    else {
        return Ok(());
    };

    let archive = stage.path().join("jdtls.tar.gz");
    let client = https_client(Duration::from_secs(300))?;
    download_archive(
        &client,
        RELEASE_URL,
        RELEASE_SHA256,
        MAX_DOWNLOAD_BYTES,
        &archive,
    )
    .await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = lock;
        publish_release(&archive, stage.path(), &dir.join(RELEASE))
    })
    .await
    .map_err(|error| InstallError::Failed(error.to_string()))?
}

fn publish_release(archive: &Path, stage: &Path, target: &Path) -> Result<(), InstallError> {
    let unpacked = stage.join("release");
    fs::create_dir(&unpacked)?;
    let mut tar = tar::Archive::new(GzDecoder::new(File::open(archive)?));
    for entry in tar.entries()? {
        let mut entry = entry?;
        let kind = entry.header().entry_type();
        if !(kind.is_file() || kind.is_dir()) || !entry.unpack_in(&unpacked)? {
            return Err(InstallError::Failed(
                "Invalid entry in the JDT LS archive".into(),
            ));
        }
    }
    if launcher(&unpacked).is_none() {
        return Err(InstallError::Failed(
            "JDT LS launcher or platform configuration missing".into(),
        ));
    }
    // The destination is only replaced if the existing release was incomplete.
    if target.exists() {
        fs::rename(target, stage.join("incomplete"))?;
    }
    fs::rename(unpacked, target)?;
    Ok(())
}

pub(super) struct WorkspaceData {
    path: PathBuf,
    _lock: Option<File>,
    _temporary: Option<TempDir>,
}

fn workspace_data(dir: &Path, root: &Path) -> Result<WorkspaceData, String> {
    let cache = dir.join("workspaces").join(RELEASE);
    let path = cache.join(format!(
        "{:x}",
        Sha256::digest(root.as_os_str().as_encoded_bytes())
    ));
    match lock_directory(&path) {
        Ok(lock) => Ok(WorkspaceData {
            path,
            _lock: Some(lock),
            _temporary: None,
        }),
        Err(InstallError::InProgress) => {
            let temporary = tempfile::Builder::new()
                .prefix("jdtls-")
                .tempdir_in(cache)
                .map_err(|error| error.to_string())?;
            Ok(WorkspaceData {
                path: temporary.path().to_path_buf(),
                _lock: None,
                _temporary: Some(temporary),
            })
        }
        Err(InstallError::Failed(error)) => Err(error),
        Err(error) => Err(format!("{error:?}")),
    }
}

pub(super) fn launch(
    dir: &Path,
    jdks: &Path,
    root: &Path,
    binary: PathBuf,
    args: Vec<String>,
) -> Result<(PathBuf, Vec<String>, Option<WorkspaceData>), String> {
    let managed = installed_jar(dir).as_deref() == Some(binary.as_path());
    if !managed && !args.is_empty() {
        return Ok((binary, args, None));
    }
    let leased = workspace_data(dir, root)?;
    let mut launch_args = Vec::new();
    let binary = if managed {
        let (java, _) = jdk::server_runtime(jdks).ok_or("JDT LS needs Java 21 or later")?;
        launch_args.extend([
            "-Declipse.application=org.eclipse.jdt.ls.core.id1".into(),
            "-Declipse.product=org.eclipse.jdt.ls.core.product".into(),
            "-Dosgi.bundles.defaultStartLevel=4".into(),
            "-Dosgi.checkConfiguration=true".into(),
            format!(
                "-Dosgi.sharedConfiguration.area={}",
                configuration(&dir.join(RELEASE)).display()
            ),
            "-Dosgi.sharedConfiguration.area.readOnly=true".into(),
            "-Dosgi.configuration.cascaded=true".into(),
            "-Xms128m".into(),
            "-Xmx1G".into(),
            "--add-modules=ALL-SYSTEM".into(),
            "--add-opens=java.base/java.util=ALL-UNNAMED".into(),
            "--add-opens=java.base/java.lang=ALL-UNNAMED".into(),
            "-jar".into(),
            binary.to_string_lossy().into_owned(),
        ]);
        java
    } else {
        binary
    };
    launch_args.extend([
        "-configuration".into(),
        leased.path.join("config").to_string_lossy().into_owned(),
        "-data".into(),
        leased.path.join("data").to_string_lossy().into_owned(),
    ]);
    launch_args.extend(args);
    Ok((binary, launch_args, Some(leased)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incomplete_distribution_is_not_detected() {
        let home = tempfile::tempdir().unwrap();
        let release = home.path().join(RELEASE);
        let plugins = release.join("plugins");
        fs::create_dir_all(&plugins).unwrap();
        let jar = plugins.join("org.eclipse.equinox.launcher_test.jar");
        fs::write(&jar, []).unwrap();
        assert!(installed_jar(home.path()).is_none());
        let config = configuration(&release);
        fs::create_dir(&config).unwrap();
        fs::write(config.join("config.ini"), []).unwrap();
        assert_eq!(installed_jar(home.path()), Some(jar));
    }

    #[test]
    fn workspaces_keep_separate_caches_and_concurrent_sessions_can_open_one_root() {
        let home = tempfile::tempdir().unwrap();
        let first = workspace_data(home.path(), Path::new("repo-a")).unwrap();
        let concurrent = workspace_data(home.path(), Path::new("repo-a")).unwrap();
        let other = workspace_data(home.path(), Path::new("repo-b")).unwrap();
        assert_ne!(first.path, concurrent.path);
        assert_ne!(first.path, other.path);

        let first_path = first.path.clone();
        let concurrent_path = concurrent.path.clone();
        drop(first);
        drop(concurrent);
        assert!(!concurrent_path.exists());
        let reopened = workspace_data(home.path(), Path::new("repo-a")).unwrap();
        assert_eq!(reopened.path, first_path);
    }
}
