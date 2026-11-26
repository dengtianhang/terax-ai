use std::ffi::OsString;
use std::fmt::Write;
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use windows_sys::Win32::Foundation::MAX_PATH;
use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

pub(super) fn system_directory() -> io::Result<PathBuf> {
    let mut buffer = [0; MAX_PATH as usize];
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    match length {
        0 => Err(io::Error::last_os_error()),
        length if length >= buffer.len() => {
            Err(io::Error::other("Windows system path is too long"))
        }
        length => Ok(OsString::from_wide(&buffer[..length]).into()),
    }
}

fn is_bare_command_path(path: &str) -> bool {
    path.bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b":\\._-~".contains(&byte))
}

fn system_powershell() -> Result<String, String> {
    let path = system_directory()
        .map_err(|error| format!("locate Windows system directory: {error}"))?
        .join(r"WindowsPowerShell\v1.0\powershell.exe");
    if let Some(path) = path.to_str().filter(|path| is_bare_command_path(path)) {
        return Ok(path.into());
    }

    let full: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut buffer = [0; MAX_PATH as usize];
    let length =
        unsafe { GetShortPathNameW(full.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32) }
            as usize;
    if (1..buffer.len()).contains(&length) {
        let short = String::from_utf16_lossy(&buffer[..length]);
        if is_bare_command_path(&short) {
            return Ok(short);
        }
    }
    Err("Windows PowerShell has no path usable by both hook shells".into())
}

pub(super) fn command(exe: &Path, agent: &str, event: &str) -> Result<String, String> {
    let powershell = system_powershell()?;
    // Both outer shells see only plain ASCII in the quoted argument.
    let mut literal = String::new();
    for unit in exe.as_os_str().encode_wide() {
        match u8::try_from(unit) {
            Ok(b'\\') => literal.push_str(r"\\"),
            Ok(byte) if byte.is_ascii_alphanumeric() || b": ._-".contains(&byte) => {
                literal.push(char::from(byte));
            }
            _ => write!(literal, r"\u{unit:04x}").expect("write to String"),
        }
    }
    let command = format!(
        r#"{powershell} -NoProfile -NonInteractive -Command "& ([regex]::Unescape('{literal}')) __terax_notify {agent} {event}""#
    );
    if command.len() > 8191 {
        return Err("Terax executable path exceeds the cmd.exe hook command limit".into());
    }
    Ok(command)
}
