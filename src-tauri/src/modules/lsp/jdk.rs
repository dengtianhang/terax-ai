use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::{
    env,
    install::{download_archive, http_error, https_client, lock_directory, InstallError},
};
use crate::modules::proc::{capture, hide_console};

const AZUL_PACKAGES: &str = "https://api.azul.com/metadata/v1/zulu/packages";
const AZUL_CDN: &str = "https://cdn.azul.com/zulu/bin/";
const METADATA_LIMIT: usize = 512 * 1024;
const DOWNLOAD_LIMIT: u64 = 512 * 1024 * 1024;
const EXTRACT_LIMIT: u64 = 1536 * 1024 * 1024;
const MIN_JDK: u32 = 8;
pub(super) const MIN_SERVER_JAVA: u32 = 21;

#[derive(Deserialize)]
struct AzulPackage {
    name: String,
    package_uuid: String,
    download_url: String,
    java_version: Vec<u32>,
    distro_version: Vec<u32>,
    openjdk_build_number: Option<u32>,
}

#[derive(Deserialize)]
struct AzulArchive {
    download_url: String,
    sha256_hash: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JdkVersion {
    major: u32,
    version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledJdk {
    pub major: u32,
    pub java_home: PathBuf,
}

pub(super) fn home(app: &AppHandle) -> Result<PathBuf, InstallError> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("jdks"))
        .map_err(|error| InstallError::Failed(error.to_string()))
}

fn azul_platform() -> Result<(&'static str, &'static str, &'static str), InstallError> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Ok(("windows", "x86_64", "-win_x64.zip")),
        ("windows", "aarch64") => Ok(("windows", "aarch64", "-win_aarch64.zip")),
        ("macos", "x86_64") => Ok(("macos", "x86_64", "-macosx_x64.tar.gz")),
        ("macos", "aarch64") => Ok(("macos", "aarch64", "-macosx_aarch64.tar.gz")),
        ("linux", "x86_64") => Ok(("linux", "x86_64", "-linux_x64.tar.gz")),
        ("linux", "aarch64") => Ok(("linux", "aarch64", "-linux_aarch64.tar.gz")),
        _ => Err(InstallError::Failed(
            "JDK downloads are unavailable for this platform".into(),
        )),
    }
}

async fn azul_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
) -> Result<T, InstallError> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(http_error)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(http_error)? {
        if bytes.len() + chunk.len() > METADATA_LIMIT {
            return Err(InstallError::Failed(
                "Azul response exceeds the size limit".into(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|error| InstallError::Failed(error.to_string()))
}

fn release_order(package: &AzulPackage) -> (&[u32], u32, &[u32]) {
    (
        &package.java_version,
        package.openjdk_build_number.unwrap_or_default(),
        &package.distro_version,
    )
}

fn best_releases(packages: Vec<AzulPackage>, suffix: &str) -> BTreeMap<u32, AzulPackage> {
    let mut releases = BTreeMap::new();
    for package in packages {
        let Some(&major) = package.java_version.first() else {
            continue;
        };
        if major < MIN_JDK
            || !package.name.ends_with(suffix)
            || !package
                .name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            || package.download_url != format!("{AZUL_CDN}{}", package.name)
            || package.package_uuid.len() != 36
            || !package
                .package_uuid
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
        {
            continue;
        }
        if releases
            .get(&major)
            .is_none_or(|current| release_order(current) < release_order(&package))
        {
            releases.insert(major, package);
        }
    }
    releases
}

async fn packages(client: &reqwest::Client) -> Result<BTreeMap<u32, AzulPackage>, InstallError> {
    let (os, arch, suffix) = azul_platform()?;
    let archive = if cfg!(windows) { "zip" } else { "tar.gz" };
    let url = format!(
        "{AZUL_PACKAGES}/?os={os}&arch={arch}&archive_type={archive}&java_package_type=jdk&javafx_bundled=false&crac_supported=false&release_status=ga&availability_types=CA&latest=true&page_size=1000"
    );
    let releases = best_releases(azul_json(client, &url).await?, suffix);
    if releases.is_empty() {
        return Err(InstallError::Failed(
            "No JDK downloads are available for this platform".into(),
        ));
    }
    Ok(releases)
}

pub(super) async fn catalog() -> Result<Vec<JdkVersion>, InstallError> {
    let client = https_client(Duration::from_secs(25))?;
    Ok(packages(&client)
        .await?
        .into_iter()
        .map(|(major, package)| JdkVersion {
            major,
            version: package
                .java_version
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join("."),
        })
        .collect())
}

fn executable(home: &Path, name: &str) -> PathBuf {
    home.join("bin")
        .join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
}

fn jdk_home(root: &Path) -> Option<PathBuf> {
    [root.to_path_buf(), root.join("Contents").join("Home")]
        .into_iter()
        .find(|dir| executable(dir, "java").is_file() && executable(dir, "javac").is_file())
}

fn find_jdk(root: &Path) -> Option<PathBuf> {
    jdk_home(root).or_else(|| {
        fs::read_dir(root)
            .ok()?
            .flatten()
            .find_map(|entry| jdk_home(&entry.path()))
    })
}

pub(super) fn installed(dir: &Path) -> Vec<InstalledJdk> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let major = entry.file_name().to_str()?.parse().ok()?;
            (major >= MIN_JDK).then_some(InstalledJdk {
                major,
                java_home: find_jdk(&entry.path())?,
            })
        })
        .collect()
}

fn java_major_version(output: &str) -> Option<u32> {
    let (version, _) = output.split_once("version \"")?.1.split_once('"')?;
    version
        .strip_prefix("1.")
        .unwrap_or(version)
        .split(|ch: char| !ch.is_ascii_digit())
        .next()?
        .parse()
        .ok()
}

fn java_major(binary: &Path) -> Option<u32> {
    let mut cmd = Command::new(binary);
    cmd.arg("-version")
        .envs(env::server_env_overlay())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    let output = capture::run(
        &mut cmd,
        Duration::from_secs(5),
        capture::Limits {
            stdout: 4096,
            stderr: 4096,
            stop_on_stdout_cap: false,
        },
    )
    .ok()?;
    if output.timed_out || output.exit_code != Some(0) {
        return None;
    }
    java_major_version(&String::from_utf8_lossy(&output.stderr))
        .or_else(|| java_major_version(&String::from_utf8_lossy(&output.stdout)))
}

pub(super) fn server_runtime(dir: &Path) -> Option<(PathBuf, u32)> {
    let local_home = env::server_env_overlay()
        .get("JAVA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("JAVA_HOME").map(PathBuf::from))
        .filter(|path| path.is_absolute())
        .map(|home| executable(&home, "java"))
        .filter(|path| path.is_file());
    let compatible = |binary: PathBuf| {
        let version = java_major(&binary)?;
        (version >= MIN_SERVER_JAVA).then_some((binary, version))
    };
    local_home
        .into_iter()
        .chain(env::resolve_binaries("java"))
        .find_map(compatible)
        .or_else(|| {
            let mut jdks = installed(dir);
            jdks.sort_by_key(|jdk| std::cmp::Reverse(jdk.major));
            jdks.into_iter()
                .filter(|jdk| jdk.major >= MIN_SERVER_JAVA)
                .map(|jdk| executable(&jdk.java_home, "java"))
                .find_map(compatible)
        })
}

pub(super) async fn install(dir: PathBuf, major: u32) -> Result<InstalledJdk, InstallError> {
    if major < MIN_JDK {
        return Err(InstallError::Failed(format!("JDK {major} is unavailable")));
    }
    let target = dir.join(major.to_string());
    let target_to_check = target.clone();
    let staged = tauri::async_runtime::spawn_blocking(move || {
        if let Some(java_home) = find_jdk(&target_to_check) {
            return Ok(Err(InstalledJdk { major, java_home }));
        }
        let lock = lock_directory(&dir)?;
        if let Some(java_home) = find_jdk(&target_to_check) {
            return Ok(Err(InstalledJdk { major, java_home }));
        }
        let stage = tempfile::Builder::new()
            .prefix(".install-")
            .tempdir_in(&dir)?;
        Ok::<_, InstallError>(Ok((lock, stage)))
    })
    .await
    .map_err(|error| InstallError::Failed(error.to_string()))??;
    let (lock, stage) = match staged {
        Ok(staged) => staged,
        Err(jdk) => return Ok(jdk),
    };
    let metadata = https_client(Duration::from_secs(25))?;
    let package = packages(&metadata)
        .await?
        .remove(&major)
        .ok_or_else(|| InstallError::Failed(format!("JDK {major} is unavailable")))?;
    let details: AzulArchive = azul_json(
        &metadata,
        &format!("{AZUL_PACKAGES}/{}", package.package_uuid),
    )
    .await?;
    if details.download_url != package.download_url
        || details.sha256_hash.len() != 64
        || !details
            .sha256_hash
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
        || !(1..=DOWNLOAD_LIMIT).contains(&details.size)
    {
        return Err(InstallError::Failed(
            "Incomplete Azul JDK download metadata".into(),
        ));
    }
    let archive = stage.path().join("archive");
    let client = https_client(Duration::from_secs(900))?;
    download_archive(
        &client,
        &package.download_url,
        &details.sha256_hash,
        // Azul reports package sizes rounded to kilobytes. SHA-256 verifies the exact bytes.
        DOWNLOAD_LIMIT,
        &archive,
    )
    .await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = lock;
        let unpacked = stage.path().join("jdk");
        fs::create_dir(&unpacked)?;
        extract(&archive, &unpacked)?;
        let java_home = find_jdk(&unpacked)
            .filter(|dir| java_major(&executable(dir, "java")) == Some(major))
            .ok_or_else(|| {
                InstallError::Failed(format!("JDK {major} did not pass the runtime check"))
            })?;
        let relative = java_home
            .strip_prefix(&unpacked)
            .map_err(|error| InstallError::Failed(error.to_string()))?;
        if target.exists() {
            fs::rename(&target, stage.path().join("incomplete"))?;
        }
        fs::rename(&unpacked, &target)?;
        Ok(InstalledJdk {
            major,
            java_home: target.join(relative),
        })
    })
    .await
    .map_err(|error| InstallError::Failed(error.to_string()))?
}

#[cfg(windows)]
fn extract(archive: &Path, destination: &Path) -> Result<(), InstallError> {
    let zip_error = |error: zip::result::ZipError| InstallError::Failed(error.to_string());
    let mut zip = zip::ZipArchive::new(File::open(archive)?).map_err(zip_error)?;
    if zip
        .decompressed_size()
        .is_none_or(|size| size > u128::from(EXTRACT_LIMIT))
    {
        return Err(InstallError::Failed(
            "JDK archive exceeds the extraction limit".into(),
        ));
    }
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(zip_error)?;
        let relative = entry
            .enclosed_name()
            .filter(|_| !entry.is_symlink())
            .ok_or_else(|| InstallError::Failed("Invalid JDK archive entry".into()))?;
        let path = destination.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(path)?;
        } else {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut file = File::options().create_new(true).write(true).open(path)?;
            std::io::copy(&mut entry, &mut file)?;
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn extract(archive: &Path, destination: &Path) -> Result<(), InstallError> {
    use std::path::Component;

    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?));
    let mut remaining = EXTRACT_LIMIT;
    for entry in tar.entries()? {
        let mut entry = entry?;
        remaining = remaining.checked_sub(entry.size()).ok_or_else(|| {
            InstallError::Failed("JDK archive exceeds the extraction limit".into())
        })?;
        let kind = entry.header().entry_type();
        let allowed_link = if kind.is_symlink() {
            let path = entry.path()?;
            let depth = path.parent().map_or(0, |parent| {
                parent
                    .components()
                    .filter(|part| matches!(part, Component::Normal(_)))
                    .count()
            });
            entry.link_name()?.is_some_and(|link| {
                link.components()
                    .try_fold(depth, |depth, part| match part {
                        Component::Normal(_) => Some(depth + 1),
                        Component::CurDir => Some(depth),
                        Component::ParentDir => depth.checked_sub(1),
                        _ => None,
                    })
                    .is_some()
            })
        } else {
            kind.is_hard_link()
        };
        if !(kind.is_file() || kind.is_dir() || allowed_link) || !entry.unpack_in(destination)? {
            return Err(InstallError::Failed("Invalid JDK archive entry".into()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package(name: &str, version: &[u32]) -> AzulPackage {
        AzulPackage {
            name: name.into(),
            package_uuid: "6dbdc0e3-dd4c-11ea-a8fe-fa163ed8e833".into(),
            download_url: format!("{AZUL_CDN}{name}"),
            java_version: version.to_vec(),
            distro_version: vec![],
            openjdk_build_number: Some(1),
        }
    }

    #[test]
    fn catalog_keeps_legacy_and_new_majors_and_chooses_the_latest_patch() {
        let rejected = AzulPackage {
            download_url: "https://example.com/zulu21-win_x64.zip".into(),
            ..package("zulu21-win_x64.zip", &[21])
        };
        let releases = best_releases(
            vec![
                package("zulu8-old-win_x64.zip", &[8, 0, 45]),
                package("zulu27-win_x64.zip", &[27, 0, 1]),
                package("zulu40-win_aarch64.zip", &[40]),
                package("zulu8-new-win_x64.zip", &[8, 0, 514]),
                package("zulu10-win_x64.zip", &[10, 0, 2]),
                rejected,
            ],
            "-win_x64.zip",
        );
        assert_eq!(releases.keys().copied().collect::<Vec<_>>(), [8, 10, 27]);
        assert_eq!(releases[&8].java_version, [8, 0, 514]);
    }

    #[test]
    fn java_version_handles_legacy_and_modern_openjdk() {
        assert_eq!(java_major_version("openjdk version \"1.8.0_514\""), Some(8));
        assert_eq!(java_major_version("java version \"21.0.11\" LTS"), Some(21));
        assert_eq!(java_major_version("openjdk version \"27.0.1.1\""), Some(27));
        assert_eq!(java_major_version("JDK not found"), None);
    }
}
