use super::fs::{blocking, file::persist_atomic};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::Path,
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;

const FILE_NAME: &str = "terax-recent-directories.json";
const KEY: &str = "directories";
const MAX_ENTRIES: usize = 10;
const MAX_PATH_BYTES: usize = 8 * 1024;
const MAX_FILE_BYTES: usize = 256 * 1024;
const READ_ERROR: &str = "Could not read recent directories";
const INVALID_FILE: &str = "Invalid recent directories file";
const WRITE_ERROR: &str = "Could not save recent directories";

#[derive(Default)]
pub struct RecentDirectoriesState(Mutex<()>);

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentDirectory {
    path: String,
    accessed_at: f64,
}

impl RecentDirectory {
    fn is_valid(&self) -> bool {
        !self.path.is_empty()
            && self.path.len() <= MAX_PATH_BYTES
            && !self.path.chars().any(char::is_control)
            && self.accessed_at.is_finite()
            && self.accessed_at >= 0.0
    }
}

async fn with_app_data<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    blocking(move || {
        let state = app.state::<RecentDirectoriesState>();
        let _guard = state
            .0
            .lock()
            .map_err(|_| "Recent directories lock unavailable")?;
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| "App data directory unavailable")?;
        work(&root)
    })
    .await
}

#[tauri::command]
pub async fn recent_directories_read(app: AppHandle) -> Result<Option<Value>, String> {
    with_app_data(app, read_at).await
}

#[tauri::command]
pub async fn recent_directories_write(
    app: AppHandle,
    directories: Vec<RecentDirectory>,
) -> Result<(), String> {
    with_app_data(app, move |root| write_at(root, directories, |_| Ok(()))).await
}

fn read_object(path: &Path) -> Result<Option<Map<String, Value>>, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(READ_ERROR.into()),
    };
    if !metadata.is_file() {
        return Err(INVALID_FILE.into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(INVALID_FILE.into());
        }
    }

    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| READ_ERROR)?
        .take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| READ_ERROR)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(INVALID_FILE.into());
    }

    match serde_json::from_slice(&bytes) {
        Ok(Value::Object(object)) => Ok(Some(object)),
        _ => Err(INVALID_FILE.into()),
    }
}

fn read_at(root: &Path) -> Result<Option<Value>, String> {
    let history = read_object(&root.join(FILE_NAME))?.and_then(|mut object| object.remove(KEY));
    match history {
        Some(value) if !value.is_array() => Err(INVALID_FILE.into()),
        value => Ok(value),
    }
}

fn write_at(
    root: &Path,
    directories: Vec<RecentDirectory>,
    before_publish: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    if directories.len() > MAX_ENTRIES || directories.iter().any(|entry| !entry.is_valid()) {
        return Err("Invalid recent directories entries".into());
    }

    let path = root.join(FILE_NAME);
    let mut object = read_object(&path)?.unwrap_or_default();
    if let Some(previous) = object.remove(KEY) {
        let previous: Vec<RecentDirectory> =
            serde_json::from_value(previous).map_err(|_| INVALID_FILE)?;
        if previous.iter().any(|entry| !entry.is_valid()) {
            return Err(INVALID_FILE.into());
        }
    }

    object.insert(
        KEY.into(),
        serde_json::to_value(directories).map_err(|_| WRITE_ERROR)?,
    );
    let bytes = serde_json::to_vec(&object).map_err(|_| WRITE_ERROR)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err("Recent directories file exceeds size limit".into());
    }

    fs::create_dir_all(root).map_err(|_| WRITE_ERROR)?;
    let mut staged = NamedTempFile::new_in(root).map_err(|_| WRITE_ERROR)?;
    staged.write_all(&bytes).map_err(|_| WRITE_ERROR)?;
    staged.as_file().sync_all().map_err(|_| WRITE_ERROR)?;
    before_publish(staged.path())?;
    persist_atomic(staged, &path).map_err(|_| WRITE_ERROR.into())
}

#[cfg(test)]
mod tests {
    use super::{read_at, write_at, RecentDirectory};
    use serde_json::{json, Value};
    use std::{ffi::OsString, fs, io::ErrorKind, path::Path};
    use tempfile::tempdir;

    const BASENAME: &str = "terax-recent-directories.json";
    const MAX_FILE: usize = 256 * 1024;
    const MAX_PATH: usize = 8 * 1024;
    const ORIGINAL: &[u8] = b"{ \n  \"directories\": [{\"path\":\"/fixture/old\",\"accessedAt\":1}],\n  \"unknown\": true\n}\n";

    fn entry(path: impl Into<String>, accessed_at: f64) -> RecentDirectory {
        RecentDirectory {
            path: path.into(),
            accessed_at,
        }
    }

    fn save(root: &Path, directories: Vec<RecentDirectory>) -> Result<(), String> {
        write_at(root, directories, |_| Ok(()))
    }

    fn names(root: &Path) -> Vec<OsString> {
        let mut names: Vec<_> = fs::read_dir(root)
            .unwrap()
            .map(|item| item.unwrap().file_name())
            .collect();
        names.sort_unstable();
        names
    }

    #[test]
    fn read_does_not_materialize_missing_path() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("not-created");
        assert_eq!(read_at(&root).unwrap(), None);
        assert_eq!(
            fs::symlink_metadata(&root).unwrap_err().kind(),
            ErrorKind::NotFound
        );
        assert_eq!(read_at(temp.path()).unwrap(), None);
        assert!(names(temp.path()).is_empty());
    }

    #[test]
    fn rejects_malformed_root_and_preserves_bytes_on_write() {
        for original in [b"{\n".as_slice(), b"[]\n".as_slice(), b"null\n".as_slice()] {
            let temp = tempdir().unwrap();
            let root = temp.path();
            let file = root.join(BASENAME);
            fs::write(&file, original).unwrap();
            let before = names(root);
            assert!(
                read_at(root).is_err(),
                "bad root was treated as readable: {original:?}"
            );
            assert_eq!(fs::read(&file).unwrap().as_slice(), original);
            assert!(save(root, vec![entry("/fixture/new", 2.0)]).is_err());
            assert_eq!(fs::read(&file).unwrap().as_slice(), original);
            assert_eq!(names(root), before);
        }
    }

    #[test]
    fn rejects_directory_at_fixed_basename() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        let occupied = root.join(BASENAME);
        fs::create_dir(&occupied).unwrap();
        let sentinel = occupied.join("fixture.txt");
        fs::write(&sentinel, b"fixture").unwrap();
        let before = names(root);
        let inside = names(&occupied);
        assert!(read_at(root).is_err());
        assert!(save(root, vec![entry("/fixture/new", 2.0)]).is_err());
        assert!(fs::symlink_metadata(&occupied).unwrap().is_dir());
        assert_eq!(fs::read(&sentinel).unwrap().as_slice(), b"fixture");
        assert_eq!(names(&occupied), inside);
        assert_eq!(names(root), before);
    }

    #[test]
    fn write_preserves_unrelated_keys_and_legacy_shape() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        let file = root.join(BASENAME);
        let original = br#"{"directories":[{"path":"/fixture/old","accessedAt":1.5}],"unknown":{"nested":[false,null,7]},"schema":2}"#;
        fs::write(&file, original).unwrap();
        assert_eq!(
            read_at(root).unwrap(),
            Some(json!([{"path":"/fixture/old","accessedAt":1.5}]))
        );
        assert_eq!(fs::read(&file).unwrap().as_slice(), original);

        save(
            root,
            vec![entry("/fixture/new", 2.5), entry("/fixture/old", 1.5)],
        )
        .unwrap();
        let directories = json!([
            {"path":"/fixture/new","accessedAt":2.5},
            {"path":"/fixture/old","accessedAt":1.5}
        ]);
        let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(
            saved,
            json!({"directories": directories, "unknown":{"nested":[false,null,7]},"schema":2})
        );
        assert_eq!(read_at(root).unwrap(), Some(directories));
        assert_eq!(names(root), vec![OsString::from(BASENAME)]);
    }

    #[test]
    fn explicit_save_creates_missing_parent_and_distinguishes_empty_list() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("new-parent");
        save(&root, vec![]).unwrap();
        assert_eq!(read_at(&root).unwrap(), Some(json!([])));
        assert_eq!(names(&root), vec![OsString::from(BASENAME)]);
        let file = root.join(BASENAME);
        fs::write(&file, b"{\"other\":42}\n").unwrap();
        assert_eq!(read_at(&root).unwrap(), None);
        assert_eq!(fs::read(&file).unwrap().as_slice(), b"{\"other\":42}\n");
    }

    #[test]
    fn rejects_oversize_or_invalid_entries_without_writing() {
        for existing in [false, true] {
            let invalid = [
                (
                    "eleven",
                    (0..11)
                        .map(|n| entry(format!("/fixture/{n}"), 1.0))
                        .collect(),
                ),
                ("empty path", vec![entry("", 1.0)]),
                (
                    "control character",
                    vec![entry("/fixture/\u{0007}name", 1.0)],
                ),
                (
                    "path over byte limit",
                    vec![entry(
                        format!("/{}a", "é".repeat(MAX_PATH / 2 - 1)) + "b",
                        1.0,
                    )],
                ),
                ("negative time", vec![entry("/fixture/item", -1.0)]),
                ("NaN time", vec![entry("/fixture/item", f64::NAN)]),
                ("infinite time", vec![entry("/fixture/item", f64::INFINITY)]),
            ];
            for (case, entries) in invalid {
                let temp = tempdir().unwrap();
                let root = temp.path().join("app-data-fixture");
                let file = root.join(BASENAME);
                if existing {
                    fs::create_dir(&root).unwrap();
                    fs::write(&file, ORIGINAL).unwrap();
                }
                assert!(save(&root, entries).is_err(), "accepted {case}");
                if existing {
                    assert_eq!(fs::read(&file).unwrap().as_slice(), ORIGINAL, "{case}");
                    assert_eq!(names(&root), vec![OsString::from(BASENAME)], "{case}");
                } else {
                    assert!(
                        names(temp.path()).is_empty(),
                        "{case} materialized the parent"
                    );
                }
            }
        }
    }

    #[test]
    fn accepts_entry_limits_in_bytes_and_count() {
        let temp = tempdir().unwrap();
        let long = format!("/{}a", "é".repeat(MAX_PATH / 2 - 1));
        assert_eq!(long.len(), MAX_PATH);
        let mut entries = vec![entry(long.clone(), 0.0)];
        entries.extend((1..10).map(|n| entry(format!("/fixture/{n}"), f64::from(n))));
        save(temp.path(), entries).unwrap();
        let saved = read_at(temp.path()).unwrap().unwrap();
        assert_eq!(saved.as_array().unwrap().len(), 10);
        assert_eq!(saved[0], json!({"path":long,"accessedAt":0.0}));
    }

    #[test]
    fn does_not_replace_history_with_bad_existing_entries() {
        for original in [
            br#"{"directories":null,"unknown":true}"#.as_slice(),
            br#"{"directories":[{"path":"","accessedAt":1}],"unknown":true}"#.as_slice(),
            br#"{"directories":[{"path":"/fixture/old","accessedAt":"1"}],"unknown":true}"#
                .as_slice(),
        ] {
            let temp = tempdir().unwrap();
            let root = temp.path();
            let file = root.join(BASENAME);
            fs::write(&file, original).unwrap();
            assert!(
                !matches!(read_at(root), Ok(None)),
                "bad entries appeared absent"
            );
            assert_eq!(fs::read(&file).unwrap().as_slice(), original);
            assert!(save(root, vec![entry("/fixture/new", 2.0)]).is_err());
            assert_eq!(fs::read(&file).unwrap().as_slice(), original);
            assert_eq!(names(root), vec![OsString::from(BASENAME)]);
        }
    }

    #[test]
    fn rejects_oversize_input_file_and_oversize_serialized_output() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        let file = root.join(BASENAME);
        let mut original = format!(
            r#"{{"pad":"{}"}}"#,
            "x".repeat(MAX_FILE - r#"{"pad":""}"#.len())
        )
        .into_bytes();
        assert_eq!(original.len(), MAX_FILE);
        fs::write(&file, &original).unwrap();
        assert_eq!(read_at(root).unwrap(), None);
        assert!(
            save(root, vec![entry("/fixture/new", 2.0)]).is_err(),
            "merged output exceeds cap"
        );
        assert_eq!(fs::read(&file).unwrap(), original);
        assert_eq!(names(root), vec![OsString::from(BASENAME)]);

        original.push(b' ');
        fs::write(&file, &original).unwrap();
        assert!(read_at(root).is_err(), "valid JSON above cap was accepted");
        assert!(save(root, vec![entry("/fixture/new", 2.0)]).is_err());
        assert_eq!(fs::read(&file).unwrap(), original);
        assert_eq!(names(root), vec![OsString::from(BASENAME)]);
    }

    #[test]
    fn does_not_replace_existing_file_on_precommit_error() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        let file = root.join(BASENAME);
        fs::write(&file, ORIGINAL).unwrap();
        let before = names(root);
        let mut injected = false;
        let result = write_at(root, vec![entry("/fixture/new", 2.5)], |staged| {
            assert_eq!(staged.parent(), Some(root));
            assert_ne!(staged, file.as_path());
            assert_eq!(fs::read(&file).unwrap().as_slice(), ORIGINAL);
            let staged_value: Value = serde_json::from_slice(&fs::read(staged).unwrap()).unwrap();
            assert_eq!(
                staged_value,
                json!({"directories":[{"path":"/fixture/new","accessedAt":2.5}],"unknown":true})
            );
            injected = true;
            Err("fixture: stop before publish".into())
        });
        assert!(injected, "did not reach precommit fault injection");
        assert!(result.is_err());
        assert_eq!(fs::read(&file).unwrap().as_slice(), ORIGINAL);
        assert_eq!(names(root), before);
    }

    #[cfg(any(unix, windows))]
    fn assert_symlink_is_rejected(make_link: impl FnOnce(&Path, &Path) -> std::io::Result<()>) {
        let temp = tempdir().unwrap();
        let root = temp.path();
        let fixture = root.join("fixture.json");
        let fixed = root.join(BASENAME);
        fs::write(&fixture, ORIGINAL).unwrap();
        make_link(&fixture, &fixed).unwrap_or_else(|err| {
            panic!("LINK COVERAGE NOT RUN: local tempdir symlink creation failed: {err}")
        });
        assert!(fs::symlink_metadata(&fixed)
            .unwrap()
            .file_type()
            .is_symlink());
        let before = names(root);
        assert!(read_at(root).is_err());
        assert!(save(root, vec![entry("/fixture/new", 2.0)]).is_err());
        assert_eq!(fs::read_link(&fixed).unwrap(), fixture);
        assert_eq!(fs::read(&fixture).unwrap().as_slice(), ORIGINAL);
        assert_eq!(names(root), before);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_basename_unix() {
        assert_symlink_is_rejected(|fixture, fixed| std::os::unix::fs::symlink(fixture, fixed));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "run explicitly to probe symlink creation on the local Windows temp volume"]
    fn rejects_symlink_basename_windows() {
        assert_symlink_is_rejected(|fixture, fixed| {
            std::os::windows::fs::symlink_file(fixture, fixed)
        });
    }
}
