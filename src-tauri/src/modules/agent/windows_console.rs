use std::collections::HashMap;
use std::ffi::OsString;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::{FILETIME, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Console::{AttachConsole, FreeConsole, ATTACH_PARENT_PROCESS};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};

fn process_parents() -> Option<HashMap<u32, u32>> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return None;
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut parents = HashMap::new();
    let mut next = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) };
    while next != 0 {
        parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
        next = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) };
    }
    Some(parents)
}

fn process_with_creation_time(pid: u32) -> Option<(OwnedHandle, u64)> {
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return None;
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let [created, exited, kernel, user] = &mut [FILETIME::default(); 4];
    if unsafe { GetProcessTimes(handle.as_raw_handle(), created, exited, kernel, user) } == 0 {
        return None;
    }
    let creation_time =
        (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
    Some((handle, creation_time))
}

fn pty_shell_ancestor(owner: u32) -> Option<(u32, OwnedHandle)> {
    let parents = process_parents()?;
    let mut pid = std::process::id();
    let mut process = process_with_creation_time(pid)?;
    for _ in 0..parents.len() {
        let parent_pid = *parents.get(&pid)?;
        let parent = process_with_creation_time(parent_pid)?;
        // A newer parent means Windows reused a process ID.
        if parent_pid == pid || parent.1 > process.1 {
            return None;
        }
        if parent_pid == owner {
            return Some((pid, process.0));
        }
        (pid, process) = (parent_pid, parent);
    }
    None
}

pub(super) fn attach_hook_console(owner: Option<OsString>) -> bool {
    let Some(owner) = owner else {
        // Already attached helpers can use CONOUT$ if AttachConsole returns false.
        unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
        return true;
    };
    let Some((pid, _process)) = owner
        .to_str()
        .and_then(|owner| owner.parse().ok())
        .and_then(pty_shell_ancestor)
    else {
        return false;
    };
    // A detached runner can give the helper its own console.
    unsafe {
        FreeConsole();
        AttachConsole(pid) != 0
    }
}
