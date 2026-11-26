#![cfg(windows)]

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Output};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

#[path = "../src/modules/agent/windows.rs"]
mod windows;

fn hook_shell(path: &Path) -> Command {
    let mut command = Command::new(path);
    command
        .creation_flags(CREATE_NO_WINDOW)
        .env_remove("TERAX_TERMINAL")
        .env("TERAX_HOOK_PERCENT", "expanded")
        .env("TERAX_HOOK_BANG", "expanded");
    command
}

fn run_powershell(shell: &Path, hook: &str) -> Output {
    hook_shell(shell)
        .args(["-NoProfile", "-NonInteractive", "-Command", hook])
        .output()
        .unwrap()
}

fn run_cmd(shell: &Path, hook: &str) -> Output {
    hook_shell(shell)
        .args(["/D", "/V:ON", "/C"])
        .raw_arg(format!(r#""{hook}""#))
        .output()
        .unwrap()
}

#[test]
fn generated_hook_runs_terax_with_literal_paths_in_both_windows_shells() {
    let system = windows::system_directory().unwrap();
    let powershell = system.join(r"WindowsPowerShell\v1.0\powershell.exe");
    let cmd = system.join("cmd.exe");
    let pwsh = std::env::var_os("TERAX_TEST_PWSH");
    let fixture = tempfile::tempdir().unwrap();

    for name in [
        "Program Files",
        "中文 O'Brien ’“” [x] ` $TERAX_HOOK_DOLLAR %TERAX_HOOK_PERCENT%!TERAX_HOOK_BANG!",
    ] {
        let dir = fixture.path().join(name);
        std::fs::create_dir(&dir).unwrap();
        let exe = dir.join("terax-probe.exe");
        std::fs::copy(env!("CARGO_BIN_EXE_terax"), &exe).unwrap();

        for (agent, event) in [("codex", "finished"), ("gemini", "attention")] {
            let hook = windows::command(&exe, agent, event).unwrap();
            let mut outputs = vec![
                ("Windows PowerShell", run_powershell(&powershell, &hook)),
                ("cmd.exe", run_cmd(&cmd, &hook)),
            ];
            if let Some(path) = &pwsh {
                outputs.push(("pwsh.exe", run_powershell(Path::new(path), &hook)));
            }
            for (shell, output) in outputs {
                assert!(output.status.success(), "{shell}: {output:?}");
                assert_eq!(output.stdout, b"{}", "{shell}: {output:?}");
                assert!(output.stderr.is_empty(), "{shell}: {output:?}");
            }
        }
    }

    let missing = fixture.path().join("missing terax.exe");
    let hook = windows::command(&missing, "codex", "finished").unwrap();
    assert!(!run_powershell(&powershell, &hook).status.success());
    assert!(!run_cmd(&cmd, &hook).status.success());
}

fn capture_powershell_conpty(
    powershell: &Path,
    script: &str,
    owner: Option<u32>,
) -> (portable_pty::ExitStatus, String) {
    let mut command = CommandBuilder::new(powershell);
    command.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    command.env("TERAX_TERMINAL", "1");
    if let Some(owner) = owner {
        command.env("TERAX_CONSOLE_OWNER_PID", owner.to_string());
    } else {
        command.env_remove("TERAX_CONSOLE_OWNER_PID");
    }

    let pair = native_pty_system().openpty(PtySize::default()).unwrap();
    let mut reader = pair.master.try_clone_reader().unwrap();
    let mut writer = pair.master.take_writer().unwrap();
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let mut buffer = [0; 1024];
        while let Ok(length) = reader.read(&mut buffer) {
            if length == 0 || send.send(buffer[..length].to_vec()).is_err() {
                break;
            }
        }
    });

    let mut child = pair.slave.spawn_command(command).unwrap();
    drop(pair.slave);
    let mut bytes = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(15);
    let status = loop {
        if let Ok(chunk) = receive.recv_timeout(Duration::from_millis(20)) {
            let start = bytes.len().saturating_sub(3);
            bytes.extend(chunk);
            // ConPTY waits for the terminal's cursor position before startup.
            for sequence in bytes[start..].windows(4) {
                if sequence == b"\x1b[6n" {
                    writer.write_all(b"\x1b[1;1R").unwrap();
                    writer.flush().unwrap();
                }
            }
        }
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            panic!(
                "ConPTY hook execution timed out: {:?}",
                String::from_utf8_lossy(&bytes)
            );
        }
    };
    drop(writer);
    drop(pair.master);
    while let Ok(chunk) = receive.recv_timeout(Duration::from_secs(5)) {
        bytes.extend(chunk);
    }
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

#[test]
fn generated_hook_emits_the_agent_marker_into_conpty() {
    let powershell = windows::system_directory()
        .unwrap()
        .join(r"WindowsPowerShell\v1.0\powershell.exe");
    let exe = Path::new(env!("CARGO_BIN_EXE_terax"));
    let hook = windows::command(exe, "codex", "finished").unwrap();
    let (status, output) = capture_powershell_conpty(&powershell, &hook, None);
    assert!(status.success(), "{status:?} {output:?}");
    assert!(
        output.contains("\x1b]777;notify;Terax;codex;finished\x07"),
        "{output:?}"
    );
}

#[test]
fn generated_hook_emits_the_agent_marker_from_a_detached_runner() {
    let powershell = windows::system_directory()
        .unwrap()
        .join(r"WindowsPowerShell\v1.0\powershell.exe");
    let exe = Path::new(env!("CARGO_BIN_EXE_terax"));
    let hook = windows::command(exe, "codex", "finished").unwrap();
    let hook_argument = hook.replace('"', r#"\""#).replace('\'', "''");
    let powershell_literal = powershell.to_string_lossy().replace('\'', "''");
    let script = format!(
        r#"
        $start = [System.Diagnostics.ProcessStartInfo]::new('{powershell_literal}')
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        $start.Arguments = '-NoProfile -NonInteractive -Command "{hook_argument}"'
        $process = [System.Diagnostics.Process]::Start($start)
        if (!$process.WaitForExit(10000)) {{ $process.Kill(); exit 3 }}
        if ($process.ExitCode -ne 0) {{ Write-Output $process.StandardError.ReadToEnd(); exit $process.ExitCode }}
        if ($process.StandardOutput.ReadToEnd() -ne '{{}}') {{ exit 2 }}
        "#
    );
    let script = script.replace('\n', ";");
    let marker = "\x1b]777;notify;Terax;codex;finished\x07";
    for (owner, should_emit) in [(std::process::id(), true), (u32::MAX, false)] {
        let (status, output) = capture_powershell_conpty(&powershell, &script, Some(owner));
        assert!(status.success(), "{status:?} {output:?}");
        assert_eq!(output.contains(marker), should_emit, "{output:?}");
        assert!(!output.contains("{}"), "{output:?}");
    }
}
