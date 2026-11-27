use super::{generate_token, process_is_alive, write_descriptor};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
use terax_control_protocol::{
    ControlDescriptor, ControlRequest, ControlResponse, MAX_MESSAGE_BYTES, PROTOCOL_VERSION,
};

pub(super) const METHOD: &str = "launch_files";
pub(super) const WORKSPACE_METHOD: &str = "launch_workspace";
pub(super) const MAX_FILES: usize = 64;
const DESCRIPTOR_LIMIT: u64 = 4096;
const ATTEMPT_LIMIT: usize = 5;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Serialize, Deserialize)]
pub(super) struct WorkspaceRequest {
    pub directory: Option<String>,
    pub files: Vec<String>,
}

pub(crate) enum WorkspaceStart {
    Reuse,
    Start(Option<fs::File>),
}

fn instance_directory(app_id: &str) -> Option<PathBuf> {
    if app_id.is_empty()
        || !app_id.bytes().any(|byte| byte.is_ascii_alphanumeric())
        || !app_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-_".contains(&byte))
    {
        return None;
    }
    Some(dirs::cache_dir()?.join("terax").join("file-launch").join(app_id))
}

#[derive(Clone)]
pub(super) struct Registration {
    path: PathBuf,
    descriptor: ControlDescriptor,
}

impl Registration {
    pub(super) fn new(app_id: &str, address: &str) -> Option<Self> {
        Self::register_in(instance_directory(app_id)?, address)
    }

    fn register_in(directory: PathBuf, address: &str) -> Option<Self> {
        fs::create_dir_all(&directory).ok()?;
        let pid = std::process::id();
        let registration = Self {
            path: directory.join(format!("{pid}.json")),
            descriptor: ControlDescriptor {
                protocol: PROTOCOL_VERSION,
                address: address.to_owned(),
                token: generate_token().ok()?,
                pid,
                app_version: env!("CARGO_PKG_VERSION").to_owned(),
            },
        };
        write_descriptor(&registration.path, &registration.descriptor).ok()?;
        Some(registration)
    }

    pub(super) fn token(&self) -> &str {
        &self.descriptor.token
    }

    pub(super) fn mark_focused(&self) {
        // The timestamp ranks instances without changing the public CLI descriptor.
        let _ = write_descriptor(&self.path, &self.descriptor);
    }

    pub(super) fn remove(&self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn candidate(entry: fs::DirEntry) -> Option<(SystemTime, ControlDescriptor)> {
    let path = entry.path();
    let pid: u32 = path.file_stem()?.to_str()?.parse().ok()?;
    if pid == 0 || path.extension()?.to_str()? != "json" || !entry.file_type().ok()?.is_file() {
        return None;
    }
    if !process_is_alive(pid) {
        let _ = fs::remove_file(path);
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let modified = file.metadata().ok()?.modified().ok()?;
    let descriptor: ControlDescriptor = serde_json::from_reader(file.take(DESCRIPTOR_LIMIT)).ok()?;
    (descriptor.pid == pid && descriptor.protocol == PROTOCOL_VERSION)
        .then_some((modified, descriptor))
}

fn try_send(descriptor: ControlDescriptor, method: &str, params: &Value) -> Option<()> {
    let address: SocketAddr = descriptor.address.parse().ok()?;
    if !address.ip().is_loopback() || descriptor.token.len() != 64 {
        return None;
    }
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(100)).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_millis(900)))
        .ok()?;
    stream
        .set_write_timeout(Some(Duration::from_millis(250)))
        .ok()?;
    let request = ControlRequest {
        protocol: PROTOCOL_VERSION,
        id: generate_token().ok()?,
        token: descriptor.token,
        method: method.to_owned(),
        params: params.clone(),
        caller: Default::default(),
    };
    let mut bytes = serde_json::to_vec(&request).ok()?;
    bytes.push(b'\n');
    if bytes.len() > MAX_MESSAGE_BYTES {
        return None;
    }
    #[cfg(windows)]
    if method == WORKSPACE_METHOD {
        // An Explorer-initiated launch can pass its foreground permission
        // to the instance that owns the window.
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(descriptor.pid);
        }
    }
    stream.write_all(&bytes).ok()?;
    let mut reply = Vec::new();
    BufReader::new(stream)
        .take((MAX_MESSAGE_BYTES + 1) as u64)
        .read_until(b'\n', &mut reply)
        .ok()?;
    if reply.len() > MAX_MESSAGE_BYTES || reply.last() != Some(&b'\n') {
        return None;
    }
    let response: ControlResponse = serde_json::from_slice(&reply).ok()?;
    (response.ok && response.id == request.id && response.protocol == PROTOCOL_VERSION)
        .then_some(())
}

fn instances(directory: &Path) -> Vec<(SystemTime, ControlDescriptor)> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut instances: Vec<_> = entries
        .take(128)
        .filter_map(Result::ok)
        .filter_map(candidate)
        .collect();
    instances.sort_unstable_by_key(|entry| std::cmp::Reverse(entry.0));
    instances
}

pub(crate) fn forward(app_id: &str, files: &[String]) -> bool {
    if files.is_empty() || files.len() > MAX_FILES {
        return false;
    }
    let Some(directory) = instance_directory(app_id) else {
        return false;
    };
    let params = json!(files);
    instances(&directory)
        .into_iter()
        .take(ATTEMPT_LIMIT)
        .any(|(_, instance)| try_send(instance, METHOD, &params).is_some())
}

fn open_lock(directory: &Path, name: &str) -> io::Result<fs::File> {
    fs::create_dir_all(directory)?;
    fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join(name))
}

fn lock_workspace_store_in(directory: &Path) -> io::Result<Option<fs::File>> {
    let lock = open_lock(directory, "workspace-store.lock")?;
    match lock.try_lock() {
        Ok(()) => Ok(Some(lock)),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(error)) => Err(error),
    }
}

pub(crate) fn lock_workspace_store(app_id: &str) -> io::Result<Option<fs::File>> {
    let directory = instance_directory(app_id)
        .ok_or_else(|| io::Error::other("workspace cache directory is unavailable"))?;
    lock_workspace_store_in(&directory)
}

fn startup_lock(directory: &Path, workspace: Option<&str>) -> io::Result<Option<fs::File>> {
    let directory = directory.join("startup");
    let name = match workspace {
        Some(path) => format!("workspace-{:x}.lock", Sha256::digest(path.as_bytes())),
        None => "startup.lock".to_owned(),
    };
    let lock = open_lock(&directory, &name)?;
    let started = Instant::now();
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(Some(lock)),
            Err(fs::TryLockError::WouldBlock) if started.elapsed() >= STARTUP_TIMEOUT => {
                return Ok(None);
            }
            Err(fs::TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(40)),
            Err(fs::TryLockError::Error(error)) => return Err(error),
        }
    }
}

pub(crate) fn reuse_workspace(
    app_id: &str,
    workspace: Option<&str>,
    files: &[String],
) -> WorkspaceStart {
    let Some(directory) = instance_directory(app_id) else {
        return WorkspaceStart::Start(None);
    };
    // The first launch keeps this lock until its workspace is ready to receive
    // another launch. A second process can then discover it before building UI.
    let lock = match startup_lock(&directory, workspace) {
        Ok(Some(lock)) => Some(lock),
        Ok(None) => return WorkspaceStart::Reuse,
        Err(error) => {
            log::warn!("could not coordinate workspace startup: {error}");
            None
        }
    };
    let params = json!({ "directory": workspace, "files": files });
    if instances(&directory)
        .into_iter()
        .any(|(_, instance)| try_send(instance, WORKSPACE_METHOD, &params).is_some())
    {
        WorkspaceStart::Reuse
    } else {
        WorkspaceStart::Start(lock)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_window_owns_the_shared_workspace_store() {
        let cache = tempfile::tempdir().unwrap();
        let owner = lock_workspace_store_in(cache.path()).unwrap().unwrap();
        assert!(lock_workspace_store_in(cache.path()).unwrap().is_none());
        drop(owner);
        assert!(lock_workspace_store_in(cache.path()).unwrap().is_some());
    }

    #[test]
    fn same_directory_start_waits_without_blocking_other_directories() {
        let cache = tempfile::tempdir().unwrap();
        let lock = startup_lock(cache.path(), Some("/project"))
            .unwrap()
            .unwrap();
        assert!(startup_lock(cache.path(), Some("/other"))
            .unwrap()
            .is_some());

        let directory = cache.path().to_owned();
        let (send, receive) = std::sync::mpsc::channel();
        let next = std::thread::spawn(move || {
            send.send(
                startup_lock(&directory, Some("/project"))
                    .unwrap()
                    .is_some(),
            )
            .unwrap();
        });
        assert_eq!(
            receive.recv_timeout(Duration::from_millis(120)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout),
        );
        drop(lock);
        assert!(receive.recv_timeout(Duration::from_secs(2)).unwrap());
        next.join().unwrap();
    }

    #[test]
    fn clean_profile_publishes_a_discoverable_instance() {
        let cache = tempfile::tempdir().unwrap();
        let directory = cache.path().join("file-launch").join("test-app");
        let registration = Registration::register_in(directory.clone(), "127.0.0.1:4312").unwrap();
        let entry = fs::read_dir(directory).unwrap().next().unwrap().unwrap();
        let (_, descriptor) = candidate(entry).unwrap();
        assert_eq!(descriptor.token, registration.token());
        registration.remove();
        assert!(!registration.path.exists());
    }
}
