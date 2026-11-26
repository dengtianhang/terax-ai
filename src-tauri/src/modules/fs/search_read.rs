use std::{io, path::Path};

use super::search_policy::check_readable;

const FILE_SIZE_CAP: usize = 5 * 1024 * 1024;

#[derive(Debug)]
pub(super) enum SearchReadError {
    PolicyDenied,
    NotAuthorized,
    InvalidPath,
    Unsupported,
    Cancelled,
    Io(io::Error),
}
impl From<io::Error> for SearchReadError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

pub(super) struct SearchRoot {
    #[cfg(windows)]
    anchor: windows::Anchor,
}

impl SearchRoot {
    pub(super) fn open(
        root: &Path,
        authorize: impl FnOnce(&Path) -> bool,
    ) -> Result<Self, SearchReadError> {
        readable(root)?;
        #[cfg(windows)]
        {
            let anchor = windows::Anchor::open(root)?;
            if !authorize(anchor.path()) {
                return Err(SearchReadError::NotAuthorized);
            }
            Ok(Self { anchor })
        }
        #[cfg(not(windows))]
        {
            let _ = authorize;
            Err(SearchReadError::Unsupported)
        }
    }
}

fn readable(path: &Path) -> Result<(), SearchReadError> {
    let text = path.to_str().ok_or(SearchReadError::InvalidPath)?;
    if check_readable(text) {
        Ok(())
    } else {
        Err(SearchReadError::PolicyDenied)
    }
}

pub(super) fn read_candidate(
    root: &SearchRoot,
    relative: &Path,
    cancel: &(dyn Fn() -> bool + Sync),
) -> Result<Option<Vec<u8>>, SearchReadError> {
    if cancel() {
        return Err(SearchReadError::Cancelled);
    }
    #[cfg(windows)]
    {
        windows::read_candidate(&root.anchor, relative, cancel)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, relative);
        Err(SearchReadError::Unsupported)
    }
}

#[cfg(windows)]
mod windows {
    use super::{readable, SearchReadError, FILE_SIZE_CAP};
    use std::{
        ffi::c_void,
        fs::{self, File},
        io::{self, Read},
        mem::{size_of, zeroed},
        os::windows::{
            ffi::OsStrExt,
            io::{AsRawHandle, FromRawHandle},
        },
        path::{Component, Path, PathBuf, Prefix},
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetFileInformationByHandle, GetFileInformationByHandleEx, GetFileType,
        GetFinalPathNameByHandleW, GetLongPathNameW, GetVolumeInformationByHandleW,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO, FILE_NAME_OPENED,
        FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_READ, FILE_TYPE_DISK, OPEN_EXISTING,
    };

    type Handle = *mut c_void;
    const SYNCHRONIZE: u32 = 0x100000;
    const FILE_SYNCHRONOUS_IO_NONALERT: u32 = 0x20;

    #[repr(C)]
    struct UnicodeString {
        length: u16,
        maximum_length: u16,
        buffer: *mut u16,
    }
    #[repr(C)]
    struct ObjectAttributes {
        length: u32,
        root: Handle,
        name: *mut UnicodeString,
        attributes: u32,
        security: *mut c_void,
        qos: *mut c_void,
    }
    #[repr(C)]
    struct IoStatus {
        status: isize,
        information: usize,
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtCreateFile(
            handle: *mut Handle,
            access: u32,
            attributes: *mut ObjectAttributes,
            status: *mut IoStatus,
            allocation: *const i64,
            file_attributes: u32,
            share: u32,
            disposition: u32,
            options: u32,
            ea: *const c_void,
            ea_length: u32,
        ) -> i32;
        fn RtlNtStatusToDosError(status: i32) -> u32;
    }

    #[derive(Debug, PartialEq)]
    struct Identity {
        volume: u64,
        id: [u8; 16],
        target: PathBuf,
        attributes: u32,
    }
    struct Guard {
        file: File,
        identity: Identity,
    }

    impl Guard {
        fn validate(&self) -> Result<(), SearchReadError> {
            if self.identity != identity(&self.file)? {
                return Err(io::Error::other("opened object changed").into());
            }
            Ok(())
        }
    }

    pub(super) struct Anchor {
        root: Guard,
        ancestors: Vec<Guard>,
    }
    impl Anchor {
        pub(super) fn path(&self) -> &Path {
            &self.root.identity.target
        }

        pub(super) fn open(root: &Path) -> Result<Self, SearchReadError> {
            let mut parts = root.components();
            let drive = match parts.next() {
                Some(Component::Prefix(prefix)) => match prefix.kind() {
                    Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => letter,
                    _ => return Err(SearchReadError::Unsupported),
                },
                _ => return Err(SearchReadError::InvalidPath),
            };
            if !matches!(parts.next(), Some(Component::RootDir)) {
                return Err(SearchReadError::InvalidPath);
            }
            for part in parts.clone() {
                match part {
                    Component::Normal(name) => {
                        validate_component(name.to_str().ok_or(SearchReadError::InvalidPath)?)?
                    }
                    _ => return Err(SearchReadError::InvalidPath),
                }
            }
            #[cfg(test)]
            super::tests::observe_root(root)?;
            let drive_path = PathBuf::from(format!("{}:\\", drive as char));
            let name: Vec<u16> = drive_path
                .as_os_str()
                .encode_wide()
                .chain(Some(0))
                .collect();
            let handle = unsafe {
                CreateFileW(
                    name.as_ptr(),
                    FILE_READ_DATA | FILE_READ_ATTRIBUTES,
                    FILE_SHARE_READ,
                    null(),
                    OPEN_EXISTING,
                    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                    null_mut(),
                )
            };
            if handle as isize == -1 {
                return Err(io::Error::last_os_error().into());
            }
            let file = unsafe { File::from_raw_handle(handle) };
            let mut current = Guard {
                identity: identity(&file)?,
                file,
            };
            let mut ancestors = Vec::new();
            for part in parts {
                let name = part
                    .as_os_str()
                    .to_str()
                    .ok_or(SearchReadError::InvalidPath)?;
                let next = open_component(&current, name)?;
                if next.identity.attributes & FILE_ATTRIBUTE_DIRECTORY == 0 {
                    return Err(io::Error::other("root component not directory").into());
                }
                ancestors.push(current);
                current = next;
            }
            if current.identity.attributes & FILE_ATTRIBUTE_DIRECTORY == 0
                || current.identity.target != fs::canonicalize(root)?
            {
                return Err(io::Error::other("root object not expected directory").into());
            }
            readable(&current.identity.target)?;
            long_path_policy(&current.identity.target)?;
            let mut fs_name = [0u16; 32];
            if unsafe {
                GetVolumeInformationByHandleW(
                    current.file.as_raw_handle(),
                    null_mut(),
                    0,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    fs_name.as_mut_ptr(),
                    fs_name.len() as u32,
                )
            } == 0
            {
                return Err(io::Error::last_os_error().into());
            }
            let end = fs_name
                .iter()
                .position(|c| *c == 0)
                .ok_or(SearchReadError::Unsupported)?;
            if String::from_utf16_lossy(&fs_name[..end]) != "NTFS" {
                return Err(SearchReadError::Unsupported);
            }
            let anchor = Self {
                root: current,
                ancestors,
            };
            anchor.root.validate()?;
            for guard in &anchor.ancestors {
                guard.validate()?;
            }
            Ok(anchor)
        }
    }

    fn validate_component(name: &str) -> Result<(), SearchReadError> {
        if name.is_empty()
            || name == "."
            || name == ".."
            || name.contains(['\\', '/', ':'])
            || name.chars().any(|c| c <= '\u{1f}')
            || name.ends_with(['.', ' '])
        {
            return Err(SearchReadError::InvalidPath);
        }
        Ok(())
    }

    fn identity(file: &File) -> Result<Identity, SearchReadError> {
        #[cfg(test)]
        super::tests::observe("metadata", Path::new(""), file)?;
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { zeroed() };
        let mut id: FILE_ID_INFO = unsafe { zeroed() };
        let handle = file.as_raw_handle();
        if unsafe { GetFileType(handle) } != FILE_TYPE_DISK {
            return Err(io::Error::other("not disk object").into());
        }
        if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0
            || unsafe {
                GetFileInformationByHandleEx(
                    handle,
                    18,
                    (&mut id as *mut FILE_ID_INFO).cast(),
                    size_of::<FILE_ID_INFO>() as u32,
                )
            } == 0
        {
            return Err(io::Error::last_os_error().into());
        }
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::other("reparse object refused").into());
        }
        let mut target = vec![0u16; 32768];
        let count = unsafe {
            GetFinalPathNameByHandleW(
                handle,
                target.as_mut_ptr(),
                target.len() as u32,
                FILE_NAME_OPENED,
            )
        } as usize;
        if count == 0 {
            return Err(io::Error::last_os_error().into());
        }
        if count >= target.len() {
            return Err(io::Error::other("opened path exceeds buffer").into());
        }
        let target =
            String::from_utf16(&target[..count]).map_err(|_| SearchReadError::InvalidPath)?;
        Ok(Identity {
            volume: id.VolumeSerialNumber,
            id: id.FileId.Identifier,
            target: target.into(),
            attributes: info.dwFileAttributes,
        })
    }

    fn open_component(parent: &Guard, name: &str) -> Result<Guard, SearchReadError> {
        let mut encoded: Vec<u16> = name.encode_utf16().collect();
        let length = u16::try_from(encoded.len() * 2).map_err(|_| SearchReadError::InvalidPath)?;
        let mut unicode = UnicodeString {
            length,
            maximum_length: length,
            buffer: encoded.as_mut_ptr(),
        };
        let mut attrs = ObjectAttributes {
            length: size_of::<ObjectAttributes>() as u32,
            root: parent.file.as_raw_handle(),
            name: &mut unicode,
            attributes: 0,
            security: null_mut(),
            qos: null_mut(),
        };
        let mut status = unsafe { zeroed() };
        let mut handle = null_mut();
        let result = unsafe {
            NtCreateFile(
                &mut handle,
                FILE_READ_DATA | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
                &mut attrs,
                &mut status,
                null(),
                0,
                FILE_SHARE_READ,
                1,
                FILE_FLAG_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
                null(),
                0,
            )
        };
        if result < 0 {
            return Err(io::Error::from_raw_os_error(
                unsafe { RtlNtStatusToDosError(result) } as i32
            )
            .into());
        }
        let file = unsafe { File::from_raw_handle(handle) };
        let actual = identity(&file)?;
        let expected = parent.identity.target.join(name);
        if actual.volume != parent.identity.volume
            || (actual.target != expected && long_path(&actual.target)? != long_path(&expected)?)
        {
            return Err(io::Error::other("opened namespace escaped parent").into());
        }
        readable(&actual.target)?;
        Ok(Guard {
            file,
            identity: actual,
        })
    }

    fn long_path(path: &Path) -> Result<PathBuf, SearchReadError> {
        // 短名必须按本次已锁定目录项展开，不能将另一hardlink名字当作唯一原名。
        let input: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut output = vec![0u16; 32768];
        let count =
            unsafe { GetLongPathNameW(input.as_ptr(), output.as_mut_ptr(), output.len() as u32) }
                as usize;
        if count == 0 {
            return Err(io::Error::last_os_error().into());
        }
        if count >= output.len() {
            return Err(io::Error::other("long path exceeds buffer").into());
        }
        let path =
            String::from_utf16(&output[..count]).map_err(|_| SearchReadError::InvalidPath)?;
        Ok(PathBuf::from(path))
    }

    fn long_path_policy(path: &Path) -> Result<(), SearchReadError> {
        readable(&long_path(path)?)
    }

    pub(super) fn read_candidate(
        anchor: &Anchor,
        relative: &Path,
        cancel: &(dyn Fn() -> bool + Sync),
    ) -> Result<Option<Vec<u8>>, SearchReadError> {
        let text = relative.to_str().ok_or(SearchReadError::InvalidPath)?;
        let components: Vec<_> = text.split(['/', '\\']).collect();
        for name in &components {
            validate_component(name)?;
        }
        if relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err(SearchReadError::InvalidPath);
        }
        readable(&anchor.root.identity.target.join(relative))?;
        #[cfg(test)]
        super::tests::observe(
            "before_open",
            &anchor.root.identity.target,
            &anchor.root.file,
        )?;
        let mut directories = Vec::<Guard>::new();
        for (index, name) in components.iter().enumerate() {
            if cancel() {
                return Err(SearchReadError::Cancelled);
            }
            let parent = directories.last().unwrap_or(&anchor.root);
            let mut guard = open_component(parent, name)?;
            if !guard
                .identity
                .target
                .starts_with(&anchor.root.identity.target)
            {
                return Err(io::Error::other("candidate escaped root").into());
            }
            long_path_policy(&guard.identity.target)?;
            if index + 1 != components.len() {
                if guard.identity.attributes & FILE_ATTRIBUTE_DIRECTORY == 0 {
                    return Err(io::Error::other("parent not directory").into());
                }
                #[cfg(test)]
                super::tests::observe("verified_directory", &guard.identity.target, &guard.file)?;
                directories.push(guard);
                continue;
            }
            if guard.identity.attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
                return Err(io::Error::other("candidate not regular file").into());
            }
            #[cfg(test)]
            super::tests::observe("verified_file", &guard.identity.target, &guard.file)?;
            for directory in anchor
                .ancestors
                .iter()
                .chain(std::iter::once(&anchor.root))
                .chain(directories.iter())
            {
                directory.validate()?;
            }
            guard.validate()?;
            return read_bytes(&mut guard.file, &guard.identity.target, cancel);
        }
        Err(SearchReadError::InvalidPath)
    }

    pub(super) fn read_bytes(
        file: &mut File,
        path: &Path,
        cancel: &(dyn Fn() -> bool + Sync),
    ) -> Result<Option<Vec<u8>>, SearchReadError> {
        #[cfg(not(test))]
        let _ = path;
        if file.metadata()?.len() > FILE_SIZE_CAP as u64 {
            return Ok(None);
        }
        #[cfg(test)]
        super::tests::observe("after_metadata", path, file)?;
        let mut bytes = Vec::new();
        let mut buffer = [0u8; 64 * 1024];
        loop {
            if cancel() {
                return Err(SearchReadError::Cancelled);
            }
            let available = buffer.len().min(FILE_SIZE_CAP + 1 - bytes.len());
            #[cfg(test)]
            {
                super::tests::observe("read", path, file)?;
                super::tests::observe_request(available);
            }
            let count = file.read(&mut buffer[..available])?;
            #[cfg(test)]
            super::tests::observe_bytes(count, bytes.len() + count);
            if count == 0 {
                break;
            }
            bytes.extend_from_slice(&buffer[..count]);
            if bytes.len() > FILE_SIZE_CAP || buffer[..count].contains(&0) {
                return Ok(None);
            }
        }
        if cancel() {
            return Err(SearchReadError::Cancelled);
        }
        Ok(Some(bytes))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        fs::{self, File},
        rc::Rc,
    };
    type Hook = Box<dyn FnMut(&str, &Path, &File) -> io::Result<()>>;
    type RootHook = Box<dyn FnMut(&Path) -> io::Result<()>>;
    thread_local! {
        static HOOK: RefCell<Option<Hook>> = RefCell::new(None);
        static ROOT_HOOK: RefCell<Option<RootHook>> = RefCell::new(None);
        static BYTE_COUNTS: Cell<(usize, usize)> = const { Cell::new((0, 0)) };
        static READ_REQUESTS: Cell<(usize, usize)> = const { Cell::new((0, 0)) };
    }
    pub(super) fn observe_request(available: usize) {
        READ_REQUESTS
            .with(|requests| requests.set((requests.get().0 + 1, requests.get().1 + available)));
    }
    pub(super) fn observe_bytes(count: usize, buffered: usize) {
        BYTE_COUNTS
            .with(|counts| counts.set((counts.get().0 + count, buffered.max(counts.get().1))));
    }
    pub(super) fn observe(stage: &str, path: &Path, file: &File) -> io::Result<()> {
        HOOK.with_borrow_mut(|hook| match hook {
            Some(hook) => hook(stage, path, file),
            None => Ok(()),
        })
    }
    pub(super) fn observe_root(path: &Path) -> io::Result<()> {
        ROOT_HOOK.with_borrow_mut(|hook| match hook {
            Some(hook) => hook(path),
            None => Ok(()),
        })
    }
    struct Hooks;
    impl Drop for Hooks {
        fn drop(&mut self) {
            HOOK.with_borrow_mut(|hook| *hook = None);
            ROOT_HOOK.with_borrow_mut(|hook| *hook = None);
        }
    }
    fn spy() -> (Rc<Cell<usize>>, Hooks) {
        let reads = Rc::new(Cell::new(0));
        let counter = reads.clone();
        HOOK.with_borrow_mut(|hook| {
            *hook = Some(Box::new(move |stage, _, _| {
                if stage == "read" {
                    counter.set(counter.get() + 1);
                }
                Ok(())
            }))
        });
        (reads, Hooks)
    }
    fn fixture() -> (tempfile::TempDir, std::path::PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("root");
        fs::create_dir_all(root.join("parent")).unwrap();
        fs::write(root.join("ok.txt"), b"allowed").unwrap();
        fs::write(root.join("parent/ok.txt"), b"allowed").unwrap();
        fs::write(root.join(".env.local"), b"secret").unwrap();
        fs::create_dir(temp.path().join("outside")).unwrap();
        fs::write(temp.path().join("outside/ok.txt"), b"outside").unwrap();
        (temp, root)
    }
    fn junction(link: &Path, target: &Path) {
        let result = std::process::Command::new("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "真实junction夹具失败: {:?}",
            result
        );
        assert!(fs::symlink_metadata(link).unwrap().file_type().is_symlink());
    }

    #[test]
    fn searchsafe_direct_secret_and_escape_read_zero() {
        let fixture = tempfile::tempdir().unwrap();
        let root_path = fixture.path().join("root");
        std::fs::create_dir(&root_path).unwrap();
        std::fs::write(root_path.join("ok.txt"), b"allowed").unwrap();
        std::fs::write(root_path.join(".env.local"), b"secret").unwrap();
        std::fs::write(fixture.path().join("outside.txt"), b"outside").unwrap();
        let root = SearchRoot::open(&root_path, |_| true).unwrap();
        assert_eq!(
            read_candidate(&root, Path::new("ok.txt"), &|| false)
                .unwrap()
                .unwrap(),
            b"allowed"
        );
        assert!(
            matches!(
                read_candidate(&root, Path::new(".env.local"), &|| false),
                Err(SearchReadError::PolicyDenied)
            ),
            "当前生产边界不能读取secret"
        );
        assert!(read_candidate(&root, Path::new("../outside.txt"), &|| false).is_err());
        assert!(read_candidate(&root, &fixture.path().join("outside.txt"), &|| false).is_err());
    }

    #[test]
    fn searchsafe_unicode_canonical_and_four_hardlink_policies() {
        let (temp, root_path) = fixture();
        let unicode = "文 档\u{2000b}.txt";
        fs::write(root_path.join(unicode), b"unicode").unwrap();
        fs::hard_link(root_path.join("ok.txt"), root_path.join("other.txt")).unwrap();
        fs::hard_link(
            root_path.join("ok.txt"),
            temp.path().join("outside/ordinary.txt"),
        )
        .unwrap();
        fs::hard_link(root_path.join("ok.txt"), root_path.join(".env.alias")).unwrap();
        fs::create_dir(temp.path().join("outside/.ssh")).unwrap();
        fs::hard_link(
            root_path.join("ok.txt"),
            temp.path().join("outside/.ssh/config"),
        )
        .unwrap();
        let canonical = fs::canonicalize(&root_path).unwrap();
        let root = SearchRoot::open(&canonical, |path| path == canonical).unwrap();
        for name in ["ok.txt", "other.txt"] {
            assert_eq!(
                read_candidate(&root, Path::new(name), &|| false)
                    .unwrap()
                    .unwrap(),
                b"allowed"
            );
        }
        assert_eq!(
            read_candidate(&root, Path::new(unicode), &|| false)
                .unwrap()
                .unwrap(),
            b"unicode"
        );
        let (reads, _hooks) = spy();
        assert!(matches!(
            read_candidate(&root, Path::new(".env.alias"), &|| false),
            Err(SearchReadError::PolicyDenied)
        ));
        assert!(matches!(
            SearchRoot::open(&temp.path().join("outside/.ssh"), |_| true),
            Err(SearchReadError::PolicyDenied)
        ));
        assert_eq!(reads.get(), 0);
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let a = File::open(root_path.join("ok.txt")).unwrap();
        let b = File::open(root_path.join(".env.alias")).unwrap();
        let mut ai: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        let mut bi: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        assert_ne!(
            unsafe { GetFileInformationByHandle(a.as_raw_handle(), &mut ai) },
            0
        );
        assert_ne!(
            unsafe { GetFileInformationByHandle(b.as_raw_handle(), &mut bi) },
            0
        );
        assert_eq!(
            (ai.nFileIndexHigh, ai.nFileIndexLow),
            (bi.nFileIndexHigh, bi.nFileIndexLow)
        );
        assert_eq!(ai.nNumberOfLinks, 5);
        println!(
            "HARDLINK same_id=true links=5 volume=\"{}\" four_path_policy_classes=true",
            ai.dwVolumeSerialNumber
        );
    }

    #[test]
    #[ignore = "requires explicitly provisioned symlink fixture"]
    fn searchsafe_precreated_symlink_gate() {
        use std::os::windows::{
            fs::{FileTypeExt, MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        };
        use windows_sys::Win32::Storage::FileSystem::{
            FileAttributeTagInfo, GetFileInformationByHandleEx, FILE_ATTRIBUTE_TAG_INFO,
        };
        let base = std::env::var_os("TERAX_PRECREATED_SYMLINK_FIXTURE")
            .expect("显式symlink gate必须设置TERAX_PRECREATED_SYMLINK_FIXTURE");
        let base = std::path::PathBuf::from(base);
        assert!(base.is_absolute(), "外部fixture必须是显式绝对路径");
        let user_root = base.join("root");
        let outside = base.join("outside");
        let root = SearchRoot::open(&user_root, |_| true).unwrap();
        let (reads, _hooks) = spy();
        for (name, relative, target, directory) in [
            (
                "file-link-outside.txt",
                "file-link-outside.txt",
                outside.join("ok.txt"),
                false,
            ),
            (
                "file-link-secret.txt",
                "file-link-secret.txt",
                user_root.join(".env.local"),
                false,
            ),
            ("dir-link", "dir-link/ok.txt", outside.clone(), true),
        ] {
            let path = user_root.join(name);
            let metadata = fs::symlink_metadata(&path).unwrap();
            assert!(metadata.file_type().is_symlink());
            assert_eq!(metadata.file_type().is_symlink_dir(), directory);
            assert_eq!(metadata.file_type().is_symlink_file(), !directory);
            assert_ne!(metadata.file_attributes() & 0x400, 0);
            assert_eq!(fs::read_link(&path).unwrap(), target);
            let link = fs::OpenOptions::new()
                .access_mode(0x80)
                .share_mode(7)
                .custom_flags(0x02200000)
                .open(&path)
                .unwrap();
            let mut tag: FILE_ATTRIBUTE_TAG_INFO = unsafe { std::mem::zeroed() };
            assert_ne!(
                unsafe {
                    GetFileInformationByHandleEx(
                        link.as_raw_handle(),
                        FileAttributeTagInfo,
                        (&mut tag as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
                        std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
                    )
                },
                0
            );
            assert_eq!(tag.ReparseTag, 0xa000000c, "非symlink tag必须硬失败");
            assert!(
                read_candidate(&root, Path::new(relative), &|| false).is_err(),
                "必须拒绝真实预制链接 {name}"
            );
            println!(
                "OPTIN_SYMLINK name={name} exact_target=true tag=0xa000000c read_calls={}",
                reads.get()
            );
        }
        assert_eq!(reads.get(), 0);
    }

    #[test]
    fn searchsafe_self_contained_junction_read_zero() {
        let (reads, _hooks) = spy();
        let (temp, root_path) = fixture();
        junction(&root_path.join("junction"), &temp.path().join("outside"));
        let root = SearchRoot::open(&root_path, |_| true).unwrap();
        assert!(read_candidate(&root, Path::new("junction/ok.txt"), &|| false).is_err());
        assert_eq!(reads.get(), 0);
    }

    #[test]
    fn searchsafe_root_parent_leaf_replacements_are_guarded() {
        for stage in ["before_open", "verified_directory", "verified_file"] {
            let (temp, root_path) = fixture();
            let root = SearchRoot::open(&root_path, |_| true).unwrap();
            let attempted = Rc::new(Cell::new(false));
            let flag = attempted.clone();
            let destination = temp.path().join("renamed");
            HOOK.with_borrow_mut(|hook| {
                *hook = Some(Box::new(move |point, path, _| {
                    if point == stage {
                        flag.set(true);
                        let error = fs::rename(path, &destination).unwrap_err();
                        assert_eq!(error.raw_os_error(), Some(32));
                    }
                    Ok(())
                }))
            });
            let _hooks = Hooks;
            assert_eq!(
                read_candidate(&root, Path::new("parent/ok.txt"), &|| false)
                    .unwrap()
                    .unwrap(),
                b"allowed"
            );
            assert!(attempted.get());
            drop(root);
            fs::rename(&root_path, temp.path().join("released-root")).unwrap();
        }
    }

    #[test]
    fn searchsafe_replacement_before_guard_acquisition_is_rejected() {
        let (temp, root_path) = fixture();
        let outside = temp.path().join("outside");
        let old_root = temp.path().join("old-root");
        ROOT_HOOK.with_borrow_mut(|hook| {
            *hook = Some(Box::new(move |root| {
                fs::rename(root, &old_root)?;
                junction(root, &outside);
                Ok(())
            }))
        });
        let _hooks = Hooks;
        assert!(SearchRoot::open(&root_path, |_| true).is_err());
        ROOT_HOOK.with_borrow_mut(|hook| *hook = None);
        let (temp, root_path) = fixture();
        let root = SearchRoot::open(&root_path, |_| true).unwrap();
        let outside = temp.path().join("outside");
        let parent = root_path.join("parent");
        let old_parent = root_path.join("old-parent");
        let attempted = Rc::new(Cell::new(false));
        let flag = attempted.clone();
        HOOK.with_borrow_mut(|hook| {
            *hook = Some(Box::new(move |stage, _, _| {
                if stage == "before_open" {
                    flag.set(true);
                    match fs::rename(&parent, &old_parent) {
                        Ok(()) => junction(&parent, &outside),
                        Err(error) => assert_eq!(error.raw_os_error(), Some(32)),
                    }
                }
                Ok(())
            }))
        });
        let result = read_candidate(&root, Path::new("parent/ok.txt"), &|| false);
        assert!(attempted.get());
        if let Ok(Some(bytes)) = result {
            assert_eq!(bytes, b"allowed");
        }
    }

    #[test]
    fn searchsafe_sharing_metadata_failure_cancel_and_release() {
        use std::os::windows::fs::OpenOptionsExt;
        let (_temp, root_path) = fixture();
        let writer = fs::OpenOptions::new()
            .write(true)
            .share_mode(7)
            .open(root_path.join("ok.txt"))
            .unwrap();
        let root = SearchRoot::open(&root_path, |_| true).unwrap();
        let (reads, _hooks) = spy();
        let error = read_candidate(&root, Path::new("ok.txt"), &|| false).unwrap_err();
        assert!(
            matches!(error, SearchReadError::Io(ref error) if error.raw_os_error() == Some(32))
        );
        assert_eq!(reads.get(), 0);
        drop(writer);
        HOOK.with_borrow_mut(|hook| {
            *hook = Some(Box::new(|stage, _, _| {
                if stage == "metadata" {
                    Err(io::Error::from_raw_os_error(87))
                } else {
                    Ok(())
                }
            }))
        });
        assert!(read_candidate(&root, Path::new("parent/ok.txt"), &|| false).is_err());
        HOOK.with_borrow_mut(|hook| *hook = None);
        fs::OpenOptions::new()
            .write(true)
            .share_mode(7)
            .open(root_path.join("parent/ok.txt"))
            .unwrap();
        let (reads, _second) = spy();
        assert!(matches!(
            read_candidate(&root, Path::new("ok.txt"), &|| true),
            Err(SearchReadError::Cancelled)
        ));
        assert_eq!(reads.get(), 0);
        drop(root);
        fs::rename(&root_path, root_path.with_file_name("released")).unwrap();
    }

    #[test]
    fn searchsafe_case_short_names_and_windows_variants() {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
        let (_temp, root_path) = fixture();
        fs::write(root_path.join("ordinary-long-document.txt"), b"allowed").unwrap();
        fs::write(root_path.join("credentials.backup"), b"secret").unwrap();
        let root = SearchRoot::open(&root_path, |_| true).unwrap();
        let upper_root = root_path.with_file_name("ROOT");
        let upper = SearchRoot::open(&upper_root, |_| true).expect("普通root大小写别名必须可用");
        assert_eq!(
            read_candidate(&upper, Path::new("ok.txt"), &|| false)
                .unwrap()
                .unwrap(),
            b"allowed"
        );
        assert_eq!(
            read_candidate(&root, Path::new("OK.TXT"), &|| false)
                .unwrap()
                .unwrap(),
            b"allowed"
        );
        let (reads, _hooks) = spy();
        for bad in [
            ".ENV.LOCAL",
            ".env.local.",
            ".env.local ",
            ".env.local:stream",
            "ok.txt:stream",
            "parent/../ok.txt",
            r"C:\outside.txt",
        ] {
            assert!(
                read_candidate(&root, Path::new(bad), &|| false).is_err(),
                "必须拒绝 {bad}"
            );
        }
        assert_eq!(reads.get(), 0);
        for (name, allowed) in [
            ("ordinary-long-document.txt", true),
            ("credentials.backup", false),
        ] {
            let input: Vec<u16> = root_path
                .join(name)
                .as_os_str()
                .encode_wide()
                .chain(Some(0))
                .collect();
            let mut output = vec![0u16; 32768];
            let count = unsafe {
                GetShortPathNameW(input.as_ptr(), output.as_mut_ptr(), output.len() as u32)
            } as usize;
            assert!(count > 0 && count < output.len());
            let short = std::path::PathBuf::from(String::from_utf16(&output[..count]).unwrap());
            let leaf = short.file_name().unwrap();
            let distinct = leaf != std::ffi::OsStr::new(name);
            println!("SHORT_NAME distinct={distinct} policy_allowed={allowed} leaf={leaf:?}");
            if !distinct {
                continue;
            }
            if allowed {
                assert_eq!(
                    read_candidate(&root, Path::new(leaf), &|| false)
                        .unwrap()
                        .unwrap(),
                    b"allowed"
                );
            } else {
                let before = reads.get();
                assert!(matches!(
                    read_candidate(&root, Path::new(leaf), &|| false),
                    Err(SearchReadError::PolicyDenied)
                ));
                assert_eq!(reads.get(), before);
            }
        }
    }

    #[test]
    fn searchsafe_bounded_read_nul_and_cancel_during_chunks() {
        let (_temp, root_path) = fixture();
        fs::write(root_path.join("limit.txt"), vec![b'a'; FILE_SIZE_CAP]).unwrap();
        fs::write(root_path.join("large.txt"), vec![b'a'; FILE_SIZE_CAP + 1]).unwrap();
        fs::write(root_path.join("binary.txt"), [b'a', b'\n', 0]).unwrap();
        let root = SearchRoot::open(&root_path, |_| true).unwrap();
        assert_eq!(
            read_candidate(&root, Path::new("limit.txt"), &|| false)
                .unwrap()
                .unwrap()
                .len(),
            FILE_SIZE_CAP
        );
        assert!(read_candidate(&root, Path::new("large.txt"), &|| false)
            .unwrap()
            .is_none());
        assert!(read_candidate(&root, Path::new("binary.txt"), &|| false)
            .unwrap()
            .is_none());
        let cancelled = std::sync::atomic::AtomicUsize::new(0);
        let result = read_candidate(&root, Path::new("limit.txt"), &|| {
            cancelled.fetch_add(1, std::sync::atomic::Ordering::SeqCst) > 3
        });
        assert!(matches!(result, Err(SearchReadError::Cancelled)));
    }

    #[test]
    fn searchsafe_growth_after_metadata_reads_only_cap_plus_probe() {
        use std::{io::Write, os::windows::fs::OpenOptionsExt};
        let (_temp, root_path) = fixture();
        let path = root_path.join("ok.txt");
        let mut file = fs::OpenOptions::new()
            .read(true)
            .share_mode(7)
            .open(&path)
            .unwrap();
        let grew = Rc::new(Cell::new(false));
        let action = grew.clone();
        HOOK.with_borrow_mut(|hook| {
            *hook = Some(Box::new(move |stage, path, _| {
                if stage == "after_metadata" {
                    let mut writer = fs::OpenOptions::new()
                        .append(true)
                        .share_mode(7)
                        .open(path)?;
                    writer.write_all(&vec![b'x'; FILE_SIZE_CAP * 2])?;
                    assert!(writer.metadata()?.len() > FILE_SIZE_CAP as u64);
                    action.set(true);
                }
                Ok(())
            }))
        });
        let _hooks = Hooks;
        BYTE_COUNTS.with(|counts| counts.set((0, 0)));
        READ_REQUESTS.with(|requests| requests.set((0, 0)));
        assert!(windows::read_bytes(&mut file, &path, &|| false)
            .unwrap()
            .is_none());
        assert!(grew.get(), "必须真实发生metadata之后的增长");
        let (read, peak) = BYTE_COUNTS.with(Cell::get);
        assert_eq!(read, FILE_SIZE_CAP + 1);
        assert_eq!(peak, FILE_SIZE_CAP + 1);
        let (calls, requested) = READ_REQUESTS.with(Cell::get);
        assert_eq!(requested, FILE_SIZE_CAP + 1);
        println!("GROWTH after_metadata=true actual_file_growth=true share_write_characterization=true product_read_loop=true calls={calls} requested={requested} bytes={read} peak_buffered={peak} result=skip");
    }

    #[test]
    fn searchsafe_nul_after_first_chunk_discards_matching_prefix() {
        let (_temp, root_path) = fixture();
        let mut bytes = vec![b'a'; 64 * 1024 + 8192];
        bytes[..7].copy_from_slice(b"needle\n");
        bytes[64 * 1024 + 17] = 0;
        fs::write(root_path.join("late-nul.txt"), &bytes).unwrap();
        assert!(bytes[..64 * 1024].windows(6).any(|part| part == b"needle"));
        let root = SearchRoot::open(&root_path, |_| true).unwrap();
        BYTE_COUNTS.with(|counts| counts.set((0, 0)));
        READ_REQUESTS.with(|requests| requests.set((0, 0)));
        let result = read_candidate(&root, Path::new("late-nul.txt"), &|| false).unwrap();
        assert!(result.is_none(), "第二块NUL必须丢弃含命中的整个文本前缀");
        let (read, peak) = BYTE_COUNTS.with(Cell::get);
        assert!(read > 64 * 1024 && read <= bytes.len());
        assert_eq!(peak, read);
        let (calls, _) = READ_REQUESTS.with(Cell::get);
        assert!(calls >= 2);
        println!("LATE_NUL first_chunk_has_match=true nul_after_64k=true calls={calls} bytes={read} prefix_published=false");
    }

    #[test]
    fn searchsafe_same_handle_survives_successful_path_change_characterization() {
        use std::os::windows::fs::OpenOptionsExt;
        let (_temp, root_path) = fixture();
        let path = root_path.join("ok.txt");
        let mut original = fs::OpenOptions::new()
            .read(true)
            .share_mode(5)
            .open(&path)
            .unwrap();
        fs::rename(&path, root_path.join("moved-allowed.txt")).unwrap();
        fs::write(&path, b"different").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"different");
        assert_eq!(
            windows::read_bytes(&mut original, &path, &|| false)
                .unwrap()
                .unwrap(),
            b"allowed"
        );
        println!("CHARACTERIZATION share_delete=true same_product_read_loop=true production_candidate_has_stricter_sharing=true");
    }

    #[test]
    fn searchsafe_read_attempt_spy_counts_before_real_io_error() {
        let (_temp, root_path) = fixture();
        let root = SearchRoot::open(&root_path, |_| true).unwrap();
        let reads = Rc::new(Cell::new(0));
        let counter = reads.clone();
        HOOK.with_borrow_mut(|hook| {
            *hook = Some(Box::new(move |stage, path, _| {
                if stage == "read" {
                    counter.set(counter.get() + 1);
                    assert!(path.ends_with("ok.txt"));
                    return Err(io::Error::from_raw_os_error(5));
                }
                Ok(())
            }))
        });
        let _hooks = Hooks;
        assert!(
            matches!(read_candidate(&root, Path::new("ok.txt"), &|| false), Err(SearchReadError::Io(ref error)) if error.raw_os_error() == Some(5))
        );
        assert_eq!(reads.get(), 1);
    }

    #[test]
    fn searchsafe_attribute_only_root_reparse_change_reads_zero() {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use std::{ffi::c_void, ptr::null_mut};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn DeviceIoControl(
                handle: *mut c_void,
                code: u32,
                input: *const c_void,
                input_len: u32,
                output: *mut c_void,
                output_len: u32,
                returned: *mut u32,
                overlapped: *mut c_void,
            ) -> i32;
        }
        let (temp, root_path) = fixture();
        let empty = root_path.join("empty");
        fs::create_dir(&empty).unwrap();
        let anchor = SearchRoot::open(&empty, |_| true).unwrap();
        let target = fs::canonicalize(temp.path().join("outside")).unwrap();
        let target = target.to_str().unwrap().strip_prefix(r"\\?\").unwrap();
        let substitute: Vec<u16> = format!(r"\??\{target}").encode_utf16().collect();
        let display: Vec<u16> = target.encode_utf16().collect();
        let sub_len = (substitute.len() * 2) as u16;
        let display_offset = sub_len + 2;
        let display_len = (display.len() * 2) as u16;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&0xa0000003u32.to_le_bytes());
        bytes.extend_from_slice(&(8 + display_offset + display_len + 2).to_le_bytes());
        bytes.extend_from_slice(&0u16.to_le_bytes());
        for value in [0u16, sub_len, display_offset, display_len] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        for value in substitute
            .into_iter()
            .chain(Some(0))
            .chain(display)
            .chain(Some(0))
        {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        let attacker = fs::OpenOptions::new()
            .access_mode(0x100)
            .share_mode(7)
            .custom_flags(0x02200000)
            .open(&empty)
            .unwrap();
        let mut returned = 0;
        assert_ne!(
            unsafe {
                DeviceIoControl(
                    attacker.as_raw_handle(),
                    0x900a4,
                    bytes.as_ptr().cast(),
                    bytes.len() as u32,
                    null_mut(),
                    0,
                    &mut returned,
                    null_mut(),
                )
            },
            0
        );
        let (reads, _hooks) = spy();
        assert!(read_candidate(&anchor, Path::new("ok.txt"), &|| false).is_err());
        assert_eq!(reads.get(), 0);
        println!("ATTRIBUTE_ONLY_REPARSE mutated=true product_read_calls=0");
    }

    #[test]
    fn searchsafe_authorization_and_cancel_precede_content() {
        let fixture = tempfile::tempdir().unwrap();
        assert!(matches!(
            SearchRoot::open(fixture.path(), |_| false),
            Err(SearchReadError::NotAuthorized)
        ));
        let root = SearchRoot::open(fixture.path(), |_| true).unwrap();
        assert!(matches!(
            read_candidate(&root, Path::new("missing"), &|| true),
            Err(SearchReadError::Cancelled)
        ));
    }
}
