use super::{generate_token, process_is_alive, write_descriptor};
use serde_json::json;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};
use terax_control_protocol::{
    ControlDescriptor, ControlRequest, ControlResponse, MAX_MESSAGE_BYTES, PROTOCOL_VERSION,
};

pub(super) const METHOD: &str = "launch_files";
pub(super) const MAX_FILES: usize = 64;
const DESCRIPTOR_LIMIT: u64 = 4096;
const ATTEMPT_LIMIT: usize = 5;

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

fn try_send(descriptor: ControlDescriptor, files: &[String]) -> Option<()> {
    let address: SocketAddr = descriptor.address.parse().ok()?;
    if !address.ip().is_loopback() || descriptor.token.len() != 64 {
        return None;
    }
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(100)).ok()?;
    stream.set_read_timeout(Some(Duration::from_millis(900))).ok()?;
    stream.set_write_timeout(Some(Duration::from_millis(250))).ok()?;
    let request = ControlRequest {
        protocol: PROTOCOL_VERSION,
        id: generate_token().ok()?,
        token: descriptor.token,
        method: METHOD.to_owned(),
        params: json!(files),
        caller: Default::default(),
    };
    let mut bytes = serde_json::to_vec(&request).ok()?;
    bytes.push(b'\n');
    if bytes.len() > MAX_MESSAGE_BYTES {
        return None;
    }
    stream.write_all(&bytes).ok()?;
    let mut reply = Vec::new();
    BufReader::new(stream).take((MAX_MESSAGE_BYTES + 1) as u64).read_until(b'\n', &mut reply).ok()?;
    if reply.len() > MAX_MESSAGE_BYTES || reply.last() != Some(&b'\n') {
        return None;
    }
    let response: ControlResponse = serde_json::from_slice(&reply).ok()?;
    (response.ok && response.id == request.id && response.protocol == PROTOCOL_VERSION).then_some(())
}

pub(crate) fn forward(app_id: &str, files: &[String]) -> bool {
    if files.is_empty() || files.len() > MAX_FILES {
        return false;
    }
    let Some(dir) = instance_directory(app_id) else { return false };
    let Ok(entries) = fs::read_dir(dir) else { return false };
    let mut instances: Vec<_> = entries.take(128).filter_map(Result::ok).filter_map(candidate).collect();
    instances.sort_unstable_by_key(|entry| std::cmp::Reverse(entry.0));
    instances.into_iter().take(ATTEMPT_LIMIT).any(|(_, instance)| try_send(instance, files).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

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
