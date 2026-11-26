use std::path::Path;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use std::{fs, io::{Read, Write}};

use serde::Serialize;
use tauri::{Emitter, Manager};
use tempfile::NamedTempFile;

use super::blocking;
use super::index::FileIndexState;
use super::mutate::note_changed;
use crate::modules::workspace::{resolve_path, WorkspaceEnv, WorkspaceRegistry};

const MAX_READ_BYTES: u64 = 10 * 1024 * 1024; // 10 MB
/// Ceiling for explicit "open anyway"; mirrored as FORCE_READ_LIMIT in useDocument.ts.
const FORCE_MAX_READ_BYTES: u64 = 50 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8 * 1024;
static FILE_REPLACE: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ReadResult {
    Text {
        content: String,
        size: u64,
        mtime: u64,
    },
    Binary {
        size: u64,
    },
    /// File exceeds MAX_READ_BYTES. UI decides whether to offer "open anyway".
    TooLarge {
        size: u64,
        limit: u64,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StatKind {
    File,
    Dir,
    Symlink,
}

#[derive(Serialize)]
pub struct FileStat {
    pub size: u64,
    pub mtime: u64,
    pub kind: StatKind,
}

fn mtime_millis(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn fs_read_file(
    path: String,
    workspace: Option<WorkspaceEnv>,
    force: Option<bool>,
) -> Result<ReadResult, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        read_file_sync(&resolve_path(&path, &workspace), force.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub async fn fs_read_binary(
    app: tauri::AppHandle,
    path: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<u8>, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let registry = app.state::<WorkspaceRegistry>();
        read_binary_authorized_sync(&resolve_path(&path, &workspace), registry.inner())
    })
    .await
}

fn read_binary_reader<R: Read>(reader: R) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take(MAX_READ_BYTES.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_READ_BYTES {
        return Err("file exceeds binary preview limit".to_string());
    }
    Ok(bytes)
}

fn read_binary_sync(p: &Path) -> Result<Vec<u8>, String> {
    let file = retry_sharing_violation(|| fs::File::open(p)).map_err(|e| e.to_string())?;
    read_binary_reader(file)
}
fn read_binary_authorized_sync(
    path: &Path,
    registry: &WorkspaceRegistry,
) -> Result<Vec<u8>, String> {
    let canonical = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !registry.is_authorized(&canonical) {
        return Err("path is outside authorized workspace".to_string());
    }
    read_binary_sync(&canonical)
}

fn retry_sharing_violation<T>(mut read: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    for _ in 0..5 {
        match read() {
            Err(error) if cfg!(windows) && error.raw_os_error() == Some(32) => {
                std::thread::sleep(std::time::Duration::from_millis(40));
            }
            result => return result,
        }
    }
    read()
}


fn read_file_sync(p: &Path, force: bool) -> Result<ReadResult, String> {
    let meta = retry_sharing_violation(|| fs::metadata(p)).map_err(|e| {
        log::debug!("fs_read_file stat({}) failed: {e}", p.display());
        e.to_string()
    })?;

    let size = meta.len();
    let limit = if force {
        FORCE_MAX_READ_BYTES
    } else {
        MAX_READ_BYTES
    };
    if size > limit {
        return Ok(ReadResult::TooLarge { size, limit });
    }

    let bytes = retry_sharing_violation(|| fs::read(p)).map_err(|e| {
        log::debug!("fs_read_file read({}) failed: {e}", p.display());
        e.to_string()
    })?;

    // Null-byte sniff on the first chunk. Not perfect (misses UTF-16 BOM
    // cases) but catches the common "this is a PNG" mistake cheaply.
    let sniff_len = bytes.len().min(BINARY_SNIFF_BYTES);
    if bytes[..sniff_len].contains(&0) {
        return Ok(ReadResult::Binary { size });
    }

    match String::from_utf8(bytes) {
        Ok(content) => Ok(ReadResult::Text {
            content,
            size,
            mtime: mtime_millis(&meta),
        }),
        Err(_) => Ok(ReadResult::Binary { size }),
    }
}

#[derive(Serialize, Clone)]
struct FileWrittenEvent {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
}

pub(crate) fn persist_atomic(staged: NamedTempFile, target: &Path) -> std::io::Result<()> {
    match staged.persist(target) {
        Ok(_) => Ok(()),
        #[cfg(windows)]
        Err(error) if error.error.kind() == std::io::ErrorKind::CrossesDevices => {
            persist_redirected(error.file, target)
        }
        Err(error) => Err(error.error),
    }
}

#[cfg(windows)]
fn persist_redirected(staged: NamedTempFile, target: &Path) -> std::io::Result<()> {
    use std::{ffi::OsString, io, os::windows::{ffi::OsStringExt, io::AsRawHandle}, path::PathBuf};
    use windows_sys::Win32::Storage::FileSystem::{GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED};

    // MSIX can redirect the staging file to a different volume from the logical AppData directory.
    let mut path = vec![0_u16; 32768];
    let length = unsafe {
        GetFinalPathNameByHandleW(
            staged.as_file().as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            FILE_NAME_NORMALIZED,
        )
    } as usize;
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    let name = target.file_name().filter(|_| length < path.len())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid destination file path"))?;
    let destination = PathBuf::from(OsString::from_wide(&path[..length])).with_file_name(name);
    staged.persist(destination).map(|_| ()).map_err(|error| error.error)
}

/// Atomic write via O_EXCL tempfile in the target's parent, then rename.
/// The random suffix is what blocks pre-staged symlink attacks.
pub(crate) fn write_atomic(
    target: &Path,
    content: &[u8],
    expected: Option<&[u8]>,
) -> std::io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has no parent")
    })?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.as_file_mut().write_all(content)?;
    tmp.as_file_mut().sync_all()?;
    let _replace = FILE_REPLACE
        .lock()
        .map_err(|_| std::io::Error::other("File write lock is unavailable"))?;
    if let Some(expected) = expected {
        let metadata = fs::symlink_metadata(target)?;
        if !metadata.is_file() || metadata.len() != expected.len() as u64 {
            return Err(std::io::Error::other("File changed on disk. Reload the diff."));
        }
        let mut actual = Vec::with_capacity(expected.len());
        fs::File::open(target)?
            .take(expected.len() as u64 + 1)
            .read_to_end(&mut actual)?;
        if actual != expected {
            return Err(std::io::Error::other("File changed on disk. Reload the diff."));
        }
        tmp.as_file().set_permissions(metadata.permissions())?;
    }
    persist_atomic(tmp, target)
}

/// Returns the new mtime so the editor can track disk state for conflict
/// detection without a follow-up stat.
#[tauri::command]
pub async fn fs_write_file(
    path: String,
    content: String,
    workspace: Option<WorkspaceEnv>,
    source: Option<String>,
    app: tauri::AppHandle,
    index: tauri::State<'_, FileIndexState>,
) -> Result<u64, String> {
    let index = index.inner().clone();
    let (path, mtime) = blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let target = resolve_path(&path, &workspace);
        let original = fs::metadata(&target).ok();
        write_atomic(&target, content.as_bytes(), None).map_err(|e| {
            log::warn!("fs_write_file({}) failed: {e}", target.display());
            e.to_string()
        })?;

        if let Some(perms) = original.as_ref().map(|m| m.permissions()) {
            let _ = fs::set_permissions(&target, perms);
        }
        if original.is_none() {
            note_changed(&index, &target);
        }
        let mtime = fs::metadata(&target).map(|m| mtime_millis(&m)).unwrap_or(0);
        Ok((path, mtime))
    })
    .await?;
    let _ = app.emit("fs:file-written", FileWrittenEvent { path, source });

    Ok(mtime)
}

#[tauri::command]
pub async fn fs_canonicalize(
    path: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<String, String> {
    blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        let p = resolve_path(&path, &workspace);
        let canon = std::fs::canonicalize(&p).map_err(|e| e.to_string())?;
        Ok(super::to_canon(&canon))
    })
    .await
}

#[tauri::command]
pub async fn fs_stat(path: String, workspace: Option<WorkspaceEnv>) -> Result<FileStat, String> {
    blocking(move || stat_path(path, workspace)).await
}

fn stat_path(path: String, workspace: Option<WorkspaceEnv>) -> Result<FileStat, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let p = resolve_path(&path, &workspace);
    let meta = std::fs::metadata(&p).map_err(|e| e.to_string())?;
    // fs::metadata follows symlinks, so the link check needs symlink_metadata.
    let kind = if std::fs::symlink_metadata(&p)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        StatKind::Symlink
    } else if meta.is_dir() {
        StatKind::Dir
    } else {
        StatKind::File
    };
    Ok(FileStat {
        size: meta.len(),
        mtime: mtime_millis(&meta),
        kind,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sharing_retry_preserves_other_errors() {
        let mut attempts = 0;
        let result: std::io::Result<()> = retry_sharing_violation(|| {
            attempts += 1;
            Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "fixture"))
        });
        assert_eq!(result.unwrap_err().kind(), std::io::ErrorKind::PermissionDenied);
        assert_eq!(attempts, 1);
    }

    #[cfg(windows)]
    #[test]
    fn read_file_recovers_after_windows_sharing_lock() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked.txt");
        fs::write(&path, "fixture").unwrap();
        let held = fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap_err().raw_os_error(), Some(32));
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(65));
            drop(held);
        });
        let result = read_file_sync(&path, false);
        release.join().unwrap();
        assert!(matches!(result.unwrap(), ReadResult::Text { content, .. } if content == "fixture"));
    }

    #[test]
    fn read_file_classifies_utf8_as_text() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.txt");
        std::fs::write(&f, b"hello world").unwrap();
        match read_file_sync(&f, false).unwrap() {
            ReadResult::Text {
                content,
                size,
                mtime,
            } => {
                assert_eq!(content, "hello world");
                assert_eq!(size, 11);
                assert!(mtime > 0);
            }
            _ => panic!("expected text"),
        }
    }

    #[test]
    fn read_file_detects_binary_via_null_byte() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.bin");
        std::fs::write(&f, b"PNG\0\x89image").unwrap();
        assert!(matches!(
            read_file_sync(&f, false).unwrap(),
            ReadResult::Binary { .. }
        ));
    }

    #[test]
    fn read_file_detects_binary_via_invalid_utf8() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.bin");
        // Invalid UTF-8 with no null byte: must still classify as binary.
        std::fs::write(&f, [0xff, 0xfe, 0xfd, 0xfc]).unwrap();
        assert!(matches!(
            read_file_sync(&f, false).unwrap(),
            ReadResult::Binary { .. }
        ));
    }

    #[test]
    fn force_lifts_the_default_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("big.txt");
        std::fs::write(&f, vec![b'a'; (MAX_READ_BYTES + 1) as usize]).unwrap();
        assert!(matches!(
            read_file_sync(&f, false).unwrap(),
            ReadResult::TooLarge { .. }
        ));
        assert!(matches!(
            read_file_sync(&f, true).unwrap(),
            ReadResult::Text { .. }
        ));
    }

    #[test]
    fn overwrites_existing_target() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("note.txt");
        std::fs::write(&target, b"old").unwrap();
        write_atomic(&target, b"new", None).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
    }

    #[test]
    fn read_binary_rejects_path_outside_authorized_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("outside.png");
        std::fs::write(&file, b"PNG").unwrap();
        let registry = WorkspaceRegistry::default();
        assert!(read_binary_authorized_sync(&file, &registry).is_err());
    }

    #[test]
    fn bounded_binary_reader_rejects_content_over_limit() {
        let bytes = vec![1u8; (MAX_READ_BYTES + 1) as usize];
        let error = read_binary_reader(std::io::Cursor::new(bytes)).unwrap_err();
        assert!(error.contains("binary preview limit"));
    }

    #[test]
    fn read_binary_returns_exact_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("image.png");
        let expected = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a];
        std::fs::write(&f, &expected).unwrap();
        assert_eq!(read_binary_sync(&f).unwrap(), expected);
    }
    #[cfg(unix)]
    #[test]
    fn does_not_follow_legacy_staging_symlink() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside.txt");
        std::fs::write(&outside, b"untouched").unwrap();

        let target = dir.path().join("note.txt");
        // Pre-stage a symlink at the legacy deterministic staging path.
        let legacy = dir.path().join(".note.txt.terax.tmp");
        symlink(&outside, &legacy).unwrap();

        write_atomic(&target, b"payload", None).unwrap();

        assert_eq!(std::fs::read(&target).unwrap(), b"payload");
        // The pre-staged symlink target must not have been written through.
        assert_eq!(std::fs::read(&outside).unwrap(), b"untouched");
    }
}
