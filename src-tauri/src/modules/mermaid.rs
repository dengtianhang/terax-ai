use std::{
    io::{self, Write},
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};

use serde::Deserialize;
use tokio::sync::Semaphore;

use super::proc::{capture, hide_console};

const OUTPUT_BYTES: usize = 4 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(25);
static RENDERER: Semaphore = Semaphore::const_new(1);

#[derive(Deserialize)]
struct Rendered {
    nonce: String,
    strict: bool,
    svg: Option<String>,
    error: Option<String>,
}

#[tauri::command]
pub(crate) async fn render_markdown_mermaid(code: String) -> Result<String, String> {
    if code.is_empty() || code.len() > 200_000 || code.encode_utf16().count() > 50_000 {
        return Err("Mermaid diagram exceeds the input limit".into());
    }
    let permit = tokio::time::timeout(TIMEOUT, RENDERER.acquire())
        .await
        .map_err(|_| "Mermaid renderer is busy")?
        .map_err(|_| "Mermaid renderer unavailable")?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        render(&code)
    })
    .await
    .map_err(|_| "Mermaid renderer stopped".to_string())?
}

fn renderer_path() -> io::Result<PathBuf> {
    let executable = std::env::current_exe()?;
    let renderer = executable.with_file_name(format!(
        "terax-mermaid-renderer{}",
        std::env::consts::EXE_SUFFIX
    ));
    if renderer.is_file() {
        return Ok(renderer);
    }
    Err(io::Error::new(io::ErrorKind::NotFound, "bundled renderer"))
}

fn render(code: &str) -> Result<String, String> {
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|_| "Could not initialize Mermaid renderer")?;
    let nonce = random.map(|byte| format!("{byte:02x}")).concat();
    let input = serde_json::to_vec(&serde_json::json!({ "code": code, "nonce": nonce }))
        .map_err(|_| "Could not encode Mermaid diagram")?;
    let profile = tempfile::Builder::new()
        .prefix("terax-mermaid-")
        .tempdir()
        .map_err(|_| "Could not create Mermaid renderer profile")?;
    let mut command = Command::new(renderer_path().map_err(|_| "Mermaid renderer unavailable")?);
    command
        .arg(profile.path())
        .current_dir(profile.path())
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for key in [
        "SYSTEMROOT",
        "WINDIR",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "HOME",
        "LANG",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XAUTHORITY",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "LD_LIBRARY_PATH",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    hide_console(&mut command);

    let result = capture::run_initialized(
        &mut command,
        TIMEOUT,
        capture::Limits {
            stdout: OUTPUT_BYTES,
            stderr: 4096,
            stop_on_stdout_cap: true,
        },
        move |child| {
            #[cfg(windows)]
            let job = super::proc::job::ProcessJob::create_for(child.id())?;
            #[cfg(not(windows))]
            let job = ();
            let mut stdin = child
                .take_stdin()
                .ok_or_else(|| io::Error::other("missing renderer input pipe"))?;
            // Keep the process deadline active even if the child cannot read its pipe.
            std::thread::Builder::new()
                .name("terax-mermaid-input".into())
                .spawn(move || {
                    let _ = stdin.write_all(&input);
                })?;
            Ok(job)
        },
    );
    let directory = profile.path().to_owned();
    if profile.close().is_err() {
        // WebView2 can release its last profile handle just after the Job closes.
        for _ in 0..20 {
            if std::fs::remove_dir_all(&directory).is_ok() || !directory.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        if directory.exists() {
            return Err("Could not close Mermaid renderer profile".into());
        }
    }
    let result = result.map_err(|_| "Could not launch Mermaid renderer")?;
    if result.timed_out {
        return Err("Mermaid render timed out".into());
    }
    if result.exit_code != Some(0) || result.stdout_truncated {
        return Err("Mermaid renderer stopped".into());
    }
    let message: Rendered =
        serde_json::from_slice(&result.stdout).map_err(|_| "Invalid Mermaid renderer response")?;
    if message.nonce != nonce || !message.strict {
        return Err("Mermaid renderer could not verify strict configuration".into());
    }
    match (message.svg, message.error) {
        (Some(svg), None) if svg.len() <= 2 * 1024 * 1024 => Ok(svg),
        (None, Some(error)) if error.len() <= 1024 => Err(error),
        _ => Err("Invalid Mermaid renderer response".into()),
    }
}
