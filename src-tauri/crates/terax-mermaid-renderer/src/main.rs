use std::{
    borrow::Cow,
    error::Error,
    io::{self, Read},
    path::PathBuf,
    process::ExitCode,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tao::{
    dpi::LogicalSize,
    event::Event,
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::run_return::EventLoopExtRunReturn,
    window::WindowBuilder,
};
use wry::{
    http::{Request, Response},
    NewWindowResponse, PermissionResponse, WebContext, WebViewBuilder,
};

const SCHEME: &str = "teraxmermaid";
#[cfg(windows)]
const ORIGIN: &str = "http://teraxmermaid.localhost";
#[cfg(not(windows))]
const ORIGIN: &str = "teraxmermaid://localhost";

const REQUEST_BYTES: u64 = 512 * 1024;
const RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const BUNDLE: &[u8] = include_bytes!(env!("TERAX_MERMAID_SCRIPT"));
const ROOT: &[u8] =
    br#"<!doctype html><meta charset="utf-8"><body><script src="/parent.js"></script>"#;
const FRAME: &[u8] = br#"<!doctype html><meta charset="utf-8"><body><div id="diagram"></div><script src="/mermaid.js"></script><script src="/render.js"></script>"#;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RenderRequest {
    code: String,
    nonce: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RenderResult {
    nonce: String,
    strict: bool,
    svg: Option<String>,
    error: Option<String>,
}

fn asset(request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let uri = request.uri();
    let path =
        if request.method() == "GET" && uri.host() == Some("localhost") && uri.query().is_none() {
            uri.path()
        } else {
            ""
        };
    let (status, content_type, content) = match path {
        "/" => (200, "text/html; charset=utf-8", ROOT),
        "/render.html" => (200, "text/html; charset=utf-8", FRAME),
        "/parent.js" => (
            200,
            "text/javascript; charset=utf-8",
            include_bytes!("parent.js").as_slice(),
        ),
        "/render.js" => (
            200,
            "text/javascript; charset=utf-8",
            include_bytes!("render.js").as_slice(),
        ),
        "/mermaid.js" => (200, "text/javascript; charset=utf-8", BUNDLE),
        _ => (404, "text/plain", b"not found".as_slice()),
    };
    let policy = match path {
        "/" => format!(
            "default-src 'none'; script-src {ORIGIN}/parent.js; frame-src {ORIGIN}/render.html; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        ),
        "/render.html" => format!(
            "default-src 'none'; script-src {ORIGIN}/mermaid.js {ORIGIN}/render.js; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors {ORIGIN}"
        ),
        _ => "default-src 'none'".into(),
    };
    Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Content-Security-Policy", policy)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .body(Cow::Borrowed(content))
        .expect("fixed renderer response headers")
}

fn render(request: RenderRequest, profile: PathBuf) -> Result<RenderResult, Box<dyn Error>> {
    let mut events = EventLoopBuilder::with_user_event().build();
    let proxy = events.create_proxy();
    let window = WindowBuilder::new()
        .with_visible(false)
        .with_inner_size(LogicalSize::new(900, 700))
        .build(&events)?;
    let mut context = WebContext::new(Some(profile));
    let serialized = serde_json::to_string(&serde_json::to_string(&request)?)?;
    let script = format!("window.teraxMermaidRequest = JSON.parse({serialized});");
    let start = format!("{ORIGIN}/");
    let frame = format!("{ORIGIN}/render.html");
    let expected_origin = start.clone();
    let navigation_start = start.clone();
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_incognito(true)
        .with_visible(false)
        .with_focused(false)
        .with_devtools(false)
        .with_initialization_script_for_main_only(script, true)
        .with_custom_protocol(SCHEME.into(), |_, request| asset(request))
        .with_navigation_handler(move |url| {
            url == navigation_start || url == frame || url == "about:blank"
        })
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_ipc_handler(move |message| {
            if message.uri().to_string() != expected_origin || message.body().len() > RESPONSE_BYTES
            {
                return;
            }
            if let Ok(result) = serde_json::from_str::<RenderResult>(message.body()) {
                if result.nonce == request.nonce {
                    let _ = proxy.send_event(result);
                }
            }
        });
    #[cfg(windows)]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder.with_additional_browser_args(
            "--no-proxy-server --disable-background-networking --disable-component-update --disable-sync --no-first-run --host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE *.localhost\"",
        )
    };
    #[cfg(target_os = "linux")]
    let view = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(
            window
                .default_vbox()
                .ok_or("renderer container unavailable")?,
        )?
    };
    #[cfg(not(target_os = "linux"))]
    let view = builder.build(&window)?;
    #[cfg(windows)]
    {
        use wry::WebViewExtWindows;
        // The only message handler belongs to this renderer. No COM host objects.
        unsafe { view.webview().Settings()?.SetAreHostObjectsAllowed(false)? };
    }
    view.load_url(&start)?;

    let deadline = Instant::now() + Duration::from_secs(20);
    let mut result = None;
    events.run_return(|event, _, flow| {
        *flow = ControlFlow::WaitUntil(deadline);
        if let Event::UserEvent(message) = event {
            result = Some(message);
            *flow = ControlFlow::Exit;
        } else if Instant::now() >= deadline {
            *flow = ControlFlow::Exit;
        }
    });
    drop(view);
    drop(window);
    result.ok_or_else(|| "Mermaid renderer timed out".into())
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    let profile: PathBuf = args.next().ok_or("missing renderer profile")?.into();
    if !profile.is_absolute() || !profile.is_dir() || args.next().is_some() {
        return Err("invalid renderer profile".into());
    }
    // The app releases stdin only after establishing the process lifetime guard.
    let mut input = Vec::new();
    io::stdin()
        .take(REQUEST_BYTES + 1)
        .read_to_end(&mut input)?;
    if input.len() as u64 > REQUEST_BYTES {
        return Err("Mermaid renderer input too large".into());
    }
    let request: RenderRequest = serde_json::from_slice(&input)?;
    if request.code.is_empty()
        || request.code.encode_utf16().count() > 50_000
        || request.nonce.len() != 32
        || !request.nonce.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("invalid Mermaid renderer input".into());
    }
    let response = render(request, profile)?;
    serde_json::to_writer(io::stdout().lock(), &response)?;
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
