//! Standalone local Chrome DevTools Protocol client for loopback preview.
//! Public [`Chrome`] owns process lifecycle; [`Session`] is the private WebSocket transport.

use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use tempfile::TempDir;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{connect, Message, WebSocket};

const LAUNCH_WAIT: Duration = Duration::from_secs(30);
const CDP_CALL_TIMEOUT: Duration = Duration::from_secs(30);
const SHUTDOWN_WAIT: Duration = Duration::from_secs(5);
const SOCKET_RW_TIMEOUT: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(50);
const MAX_CAPTURED_ERRORS: usize = 32;
const MAX_ERROR_CHARS: usize = 1024;

/// Headless Chrome on loopback for preview screenshots and scripted evaluation.
pub struct Chrome {
    child: Child,
    _profile: TempDir,
    session: Session,
}

impl Chrome {
    pub fn reload(&mut self) -> Result<()> {
        self.eval("globalThis.__mauriAwaitingReload = true")?;
        self.session.call("Page.reload", json!({}))?;
        wait_for_load(&mut self.session, LAUNCH_WAIT, None)
    }
    pub fn click(&mut self, x: f64, y: f64) -> Result<()> {
        for kind in ["mousePressed", "mouseReleased"] {
            self.session.call(
                "Input.dispatchMouseEvent",
                json!({"type":kind,"x":x,"y":y,"button":"left","buttons":if kind=="mousePressed" {1} else {0},"clickCount":1}),
            )?;
        }
        Ok(())
    }
    pub fn viewport(&mut self, width: u32, height: u32) -> Result<()> {
        self.session.call(
            "Emulation.setDeviceMetricsOverride",
            json!({"width":width,"height":height,"deviceScaleFactor":1,"mobile":false}),
        )?;
        Ok(())
    }
    pub fn launch(url: &str) -> Result<Self> {
        ensure_allowed_launch_url(url)?;
        let chrome = discover_chrome()?;
        let profile = tempfile::Builder::new()
            .prefix("mauri-chrome-")
            .tempdir()
            .context("chrome user-data tempdir")?;
        let user_data = profile.path().to_path_buf();

        let child = spawn_chrome(&chrome, &user_data, url)?;
        let mut launch = LaunchGuard {
            child: Some(child),
            profile: Some(profile),
        };

        let port = read_devtools_port(&user_data, LAUNCH_WAIT)
            .with_context(|| "reading DevToolsActivePort after Chrome launch")?;

        let targets = fetch_json_targets(port, LAUNCH_WAIT)
            .with_context(|| format!("fetching /json/list on loopback:{port}"))?;
        let ws_url =
            select_page_ws_url(&targets).with_context(|| "no page target in /json/list")?;

        let mut session = Session::connect(&ws_url)?;
        session.call("Page.enable", json!({}))?;
        session.call("Runtime.enable", json!({}))?;
        // Chrome already has the launch URL. A second navigation could discard
        // the first input or execute a project's startup code twice.
        wait_for_load(&mut session, LAUNCH_WAIT, Some(url))?;

        let child = launch.child.take().context("launch guard missing child")?;
        let profile = launch
            .profile
            .take()
            .context("launch guard missing profile")?;

        Ok(Self {
            child,
            _profile: profile,
            session,
        })
    }

    pub fn eval(&mut self, expression: &str) -> Result<Value> {
        let result = self.session.call(
            "Runtime.evaluate",
            json!({
                "expression": expression,
                "awaitPromise": true,
                "returnByValue": true,
            }),
        )?;
        if !result.get("exceptionDetails").is_none_or(Value::is_null) {
            bail!(format_exception(&result["exceptionDetails"]));
        }
        Ok(result
            .get("result")
            .and_then(|r| r.get("value"))
            .cloned()
            .unwrap_or(Value::Null))
    }

    pub fn capture(&mut self) -> Result<Vec<u8>> {
        let result = self
            .session
            .call("Page.captureScreenshot", json!({"format": "png"}))?;
        let data = result
            .get("data")
            .and_then(Value::as_str)
            .context("Page.captureScreenshot missing data")?;
        let bytes = STANDARD
            .decode(data)
            .context("decode Page.captureScreenshot base64")?;
        ensure_png(&bytes)?;
        Ok(bytes)
    }

    /// Bounded page errors seen on the CDP socket while waiting for command replies.
    pub fn errors(&self) -> &[String] {
        self.session.errors()
    }
}

impl Drop for Chrome {
    fn drop(&mut self) {
        let _ = self.session.call("Page.close", json!({}));
        shutdown_child(&mut self.child);
    }
}

/// Kills Chrome and drops the profile tempdir on any early launch failure.
struct LaunchGuard {
    child: Option<Child>,
    profile: Option<TempDir>,
}

impl Drop for LaunchGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            shutdown_child(&mut child);
        }
    }
}

/// Private CDP WebSocket session (loopback only).
struct Session {
    ws: WebSocket<MaybeTlsStream<TcpStream>>,
    next_id: u64,
    errors: Vec<String>,
}

impl Session {
    fn connect(ws_url: &str) -> Result<Self> {
        ensure_loopback_ws(ws_url)?;
        let (mut socket, _) =
            connect(ws_url).with_context(|| format!("websocket connect {ws_url}"))?;
        set_socket_timeouts(&mut socket, SOCKET_RW_TIMEOUT, SOCKET_RW_TIMEOUT)?;
        Ok(Self {
            ws: socket,
            next_id: 1,
            errors: Vec::new(),
        })
    }

    fn errors(&self) -> &[String] {
        &self.errors
    }

    fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.call_with_deadline(method, params, CDP_CALL_TIMEOUT)
    }

    fn call_with_deadline(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value> {
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        let request = json!({"id": id, "method": method, "params": params});
        set_socket_timeouts(&mut self.ws, SOCKET_RW_TIMEOUT, SOCKET_RW_TIMEOUT)?;
        self.ws
            .send(Message::Text(request.to_string().into()))
            .context("cdp send")?;

        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                bail!("cdp call timed out after {timeout:?}");
            }
            let read_for = remaining.min(SOCKET_RW_TIMEOUT);
            set_socket_timeouts(&mut self.ws, read_for, SOCKET_RW_TIMEOUT)?;
            match self.ws.read() {
                Ok(Message::Text(text)) => {
                    let value: Value = serde_json::from_str(&text).context("cdp message json")?;
                    if let Some(result) = take_cdp_result(&value, id)? {
                        return result;
                    }
                    record_cdp_event(&mut self.errors, &value);
                }
                Ok(Message::Close(_)) => bail!("cdp websocket closed"),
                Ok(_) => continue,
                Err(tungstenite::Error::Io(ref err))
                    if matches!(
                        err.kind(),
                        std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                    ) =>
                {
                    continue;
                }
                Err(err) => return Err(err).context("cdp read"),
            }
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.ws.close(None);
    }
}

fn set_socket_timeouts(
    ws: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    read: Duration,
    write: Duration,
) -> Result<()> {
    if let MaybeTlsStream::Plain(stream) = ws.get_mut() {
        stream.set_read_timeout(Some(read))?;
        stream.set_write_timeout(Some(write))?;
    }
    Ok(())
}

/// Returns `Some(Ok/Err)` when `msg` is the CDP response for `id`; `None` for events/other ids.
fn take_cdp_result(msg: &Value, id: u64) -> Result<Option<Result<Value>>> {
    if msg.get("id").and_then(Value::as_u64) != Some(id) {
        return Ok(None);
    }
    if let Some(error) = msg.get("error") {
        return Ok(Some(Err(anyhow::anyhow!("cdp error: {error}"))));
    }
    Ok(Some(
        msg.get("result")
            .cloned()
            .context("cdp response missing result"),
    ))
}

fn ensure_allowed_launch_url(url: &str) -> Result<()> {
    if url.starts_with("data:") {
        return Ok(());
    }
    let (scheme, rest) = url
        .split_once("://")
        .context("launch url must include a scheme")?;
    if scheme != "http" && scheme != "https" {
        bail!("refusing non-loopback launch url: {url}");
    }
    let host = loopback_authority(rest)?;
    if host == "127.0.0.1" || host.eq_ignore_ascii_case("localhost") || host == "::1" {
        Ok(())
    } else {
        bail!("refusing non-loopback launch url: {url}");
    }
}

fn page_matches_url(session: &mut Session, url: &str) -> Result<bool> {
    let result = session.call(
        "Runtime.evaluate",
        json!({
            "expression": "location.href",
            "returnByValue": true,
        }),
    )?;
    let current = result
        .get("result")
        .and_then(|r| r.get("value"))
        .and_then(Value::as_str)
        .unwrap_or("");
    Ok(urls_equivalent(current, url))
}

fn urls_equivalent(a: &str, b: &str) -> bool {
    fn norm(s: &str) -> &str {
        s.trim_end_matches('/')
    }
    norm(a) == norm(b)
}

fn spawn_chrome(chrome: &Path, user_data: &Path, url: &str) -> Result<Child> {
    let mut cmd = Command::new(chrome);
    cmd.args([
        "--headless=new",
        "--enable-unsafe-webgpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-translate",
        "--metrics-recording-only",
        "--mute-audio",
    ])
    .arg(format!("--user-data-dir={}", user_data.display()))
    .arg("--remote-debugging-port=0")
    .arg(url)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.spawn()
        .with_context(|| format!("spawn Chrome at {}", chrome.display()))
}

fn shutdown_child(child: &mut Child) {
    let _ = child.kill();
    let deadline = Instant::now() + SHUTDOWN_WAIT;
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(POLL),
            Err(_) => return,
        }
    }
}

fn discover_chrome() -> Result<PathBuf> {
    if let Ok(raw) = std::env::var("MAURI_CHROME") {
        let path = PathBuf::from(&raw);
        if path.is_file() {
            return Ok(path);
        }
        bail!("MAURI_CHROME is not a file: {raw}");
    }
    for path in platform_executable_candidates() {
        if path.is_file() {
            return Ok(path);
        }
    }
    for name in path_executable_names() {
        if let Some(path) = find_on_path(name) {
            return Ok(path);
        }
    }
    bail!("Chrome/Chromium not found; install it or set MAURI_CHROME");
}

fn platform_executable_candidates() -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        vec![
            PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
            PathBuf::from("/Applications/Chromium.app/Contents/MacOS/Chromium"),
        ]
    }
    #[cfg(target_os = "windows")]
    {
        let mut out = Vec::new();
        if let Ok(pf) = std::env::var("PROGRAMFILES") {
            out.push(
                PathBuf::from(pf)
                    .join("Google")
                    .join("Chrome")
                    .join("Application")
                    .join("chrome.exe"),
            );
        }
        if let Ok(pf86) = std::env::var("PROGRAMFILES(X86)") {
            out.push(
                PathBuf::from(pf86)
                    .join("Google")
                    .join("Chrome")
                    .join("Application")
                    .join("chrome.exe"),
            );
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            out.push(
                PathBuf::from(local)
                    .join("Google")
                    .join("Chrome")
                    .join("Application")
                    .join("chrome.exe"),
            );
        }
        return out;
    }
    #[cfg(target_os = "linux")]
    {
        return vec![
            PathBuf::from("/usr/bin/google-chrome-stable"),
            PathBuf::from("/usr/bin/google-chrome"),
            PathBuf::from("/usr/bin/chromium"),
            PathBuf::from("/usr/bin/chromium-browser"),
            PathBuf::from("/snap/bin/chromium"),
        ];
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Vec::new()
    }
}

fn path_executable_names() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &["chrome.exe"]
    }
    #[cfg(not(windows))]
    {
        &[
            "google-chrome-stable",
            "google-chrome",
            "chromium-browser",
            "chromium",
            "chrome",
        ]
    }
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn parse_devtools_active_port(contents: &str) -> Result<u16> {
    let first = contents
        .lines()
        .next()
        .filter(|line| !line.is_empty())
        .context("DevToolsActivePort missing port line")?;
    first
        .parse::<u16>()
        .with_context(|| format!("invalid DevToolsActivePort port: {first}"))
}

fn read_devtools_port(user_data: &Path, timeout: Duration) -> Result<u16> {
    let path = user_data.join("DevToolsActivePort");
    let body = wait_for_file(&path, timeout)?;
    parse_devtools_active_port(&body)
}

fn wait_for_file(path: &Path, timeout: Duration) -> Result<String> {
    let deadline = Instant::now() + timeout;
    loop {
        if path.is_file() {
            return std::fs::read_to_string(path)
                .with_context(|| format!("read {}", path.display()));
        }
        if Instant::now() >= deadline {
            bail!("timed out waiting for {}", path.display());
        }
        thread::sleep(POLL);
    }
}

fn fetch_json_targets(port: u16, timeout: Duration) -> Result<Vec<Value>> {
    let deadline = Instant::now() + timeout;
    loop {
        match http_get_json(port, "/json/list") {
            Ok(list) => return Ok(list),
            Err(err) if Instant::now() < deadline => {
                let _ = err;
                thread::sleep(POLL);
            }
            Err(err) => return Err(err),
        }
    }
}

fn http_get_json(port: u16, path: &str) -> Result<Vec<Value>> {
    let body = http_get_loopback(port, path)?;
    let value: Value = serde_json::from_slice(&body).context("parse JSON from DevTools HTTP")?;
    value
        .as_array()
        .cloned()
        .context("/json/list expected JSON array")
}

fn devtools_http_request(port: u16, path: &str) -> String {
    format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n")
}

fn http_get_loopback(port: u16, path: &str) -> Result<Vec<u8>> {
    ensure_loopback_port(port)?;
    let mut stream = TcpStream::connect(("127.0.0.1", port)).context("connect DevTools HTTP")?;
    stream.set_read_timeout(Some(SOCKET_RW_TIMEOUT))?;
    stream.set_write_timeout(Some(SOCKET_RW_TIMEOUT))?;
    let request = devtools_http_request(port, path);
    stream
        .write_all(request.as_bytes())
        .context("write DevTools HTTP request")?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    while buf.len() < 4 * 1024 * 1024 {
        let n = stream
            .read(&mut chunk)
            .context("read DevTools HTTP response")?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = std::str::from_utf8(&buf[..end])?;
            let len = head
                .lines()
                .filter_map(|s| s.split_once(':'))
                .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                .and_then(|(_, n)| n.trim().parse::<usize>().ok());
            if len.is_some_and(|n| buf.len() - end - 4 >= n) {
                break;
            }
        }
    }
    http_body(&buf).context("parse DevTools HTTP response")
}

fn http_body(response: &[u8]) -> Result<Vec<u8>> {
    let text = std::str::from_utf8(response).context("devtools http not utf-8")?;
    let (_head, body) = text
        .split_once("\r\n\r\n")
        .context("devtools http missing body")?;
    Ok(body.as_bytes().to_vec())
}

fn select_page_ws_url(targets: &[Value]) -> Result<String> {
    for target in targets {
        let ty = target.get("type").and_then(Value::as_str).unwrap_or("");
        if ty == "page" {
            if let Some(url) = target.get("webSocketDebuggerUrl").and_then(Value::as_str) {
                return Ok(url.to_string());
            }
        }
    }
    bail!("no page target with webSocketDebuggerUrl");
}

fn loopback_authority(rest: &str) -> Result<&str> {
    let raw = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if raw.contains('@') {
        bail!("unexpected credentials");
    }
    let authority = raw.parse::<tungstenite::http::uri::Authority>()?;
    let host = authority.host();
    if host != "127.0.0.1" && !host.eq_ignore_ascii_case("localhost") && host != "[::1]" {
        bail!("expected loopback host");
    }
    Ok(if host == "[::1]" {
        "::1"
    } else if host == "127.0.0.1" {
        "127.0.0.1"
    } else {
        "localhost"
    })
}

fn ensure_loopback_ws(url: &str) -> Result<()> {
    let rest = url
        .strip_prefix("ws://")
        .or_else(|| url.strip_prefix("wss://"))
        .context("websocket url must be ws:// or wss://")?;
    let host = loopback_authority(rest)?;
    if host != "127.0.0.1" && host != "localhost" && host != "::1" {
        bail!("refusing non-loopback devtools websocket: {url}");
    }
    Ok(())
}

fn ensure_loopback_port(port: u16) -> Result<()> {
    if port == 0 {
        bail!("refusing invalid devtools port 0");
    }
    Ok(())
}

fn wait_for_load(session: &mut Session, timeout: Duration, target: Option<&str>) -> Result<()> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let ready = session
            .call(
                "Runtime.evaluate",
                json!({
                    "expression": "globalThis.__mauriAwaitingReload ? 'loading' : document.readyState",
                    "returnByValue": true,
                }),
            )
            .ok()
            .and_then(|v| v.get("result")?.get("value")?.as_str().map(str::to_string));
        // Deferred scripts and module imports are still pending at interactive.
        if ready.as_deref() == Some("complete")
            && target.is_none_or(|url| page_matches_url(session, url).unwrap_or(false))
        {
            return Ok(());
        }
        thread::sleep(POLL);
    }
    bail!("Timed out waiting for the requested page and its modules")
}

fn format_exception(details: &Value) -> String {
    let text = details
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("JavaScript exception");
    let desc = details
        .get("exception")
        .and_then(|e| e.get("description"))
        .and_then(Value::as_str);
    match desc {
        Some(d) if !d.is_empty() => format!("{text}: {d}"),
        _ => text.to_string(),
    }
}

/// Collects `Runtime.exceptionThrown` and `console.error` CDP events into a bounded buffer.
fn record_cdp_event(errors: &mut Vec<String>, msg: &Value) {
    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        return;
    };
    match method {
        "Runtime.exceptionThrown" => {
            let Some(details) = msg.get("params").and_then(|p| p.get("exceptionDetails")) else {
                return;
            };
            push_captured_error(errors, format_exception(details));
        }
        "Runtime.consoleAPICalled" => {
            let Some(params) = msg.get("params") else {
                return;
            };
            if params.get("type").and_then(Value::as_str) != Some("error") {
                return;
            }
            if let Some(text) = format_console_error(params) {
                push_captured_error(errors, text);
            }
        }
        _ => {}
    }
}

fn format_console_error(params: &Value) -> Option<String> {
    let args = params.get("args")?.as_array()?;
    let parts: Vec<String> = args.iter().filter_map(remote_object_text).collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

fn remote_object_text(arg: &Value) -> Option<String> {
    if let Some(desc) = arg.get("description").and_then(Value::as_str) {
        if !desc.is_empty() {
            return Some(desc.to_string());
        }
    }
    match arg.get("value") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        Some(Value::Bool(b)) => Some(b.to_string()),
        Some(Value::Null) => Some("null".to_string()),
        _ => None,
    }
}

fn push_captured_error(errors: &mut Vec<String>, text: String) {
    if errors.len() >= MAX_CAPTURED_ERRORS {
        return;
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    errors.push(truncate_error(trimmed));
}

fn truncate_error(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars().take(MAX_ERROR_CHARS) {
        out.push(ch);
    }
    out
}

fn ensure_png(bytes: &[u8]) -> Result<()> {
    const SIG: &[u8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() >= SIG.len() && bytes.starts_with(SIG) {
        Ok(())
    } else {
        bail!("screenshot is not PNG");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn devtools_active_port_first_line() -> Result<()> {
        assert_eq!(parse_devtools_active_port("9222\n/dev/shm/foo\n")?, 9222);
        assert!(parse_devtools_active_port("\n").is_err());
        Ok(())
    }

    #[test]
    fn http_body_splits_headers() -> Result<()> {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[]";
        assert_eq!(http_body(raw)?, b"[]");
        Ok(())
    }

    #[test]
    fn devtools_http_request_includes_host_port() {
        let req = devtools_http_request(9222, "/json/list");
        assert!(req.contains("Host: 127.0.0.1:9222"));
    }

    #[test]
    fn select_page_target_prefers_page() -> Result<()> {
        let list = vec![
            json!({"type":"browser","webSocketDebuggerUrl":"ws://127.0.0.1/1"}),
            json!({"type":"page","webSocketDebuggerUrl":"ws://127.0.0.1/2"}),
        ];
        assert_eq!(select_page_ws_url(&list)?, "ws://127.0.0.1/2");
        Ok(())
    }

    #[test]
    fn loopback_ws_rejects_remote_host() {
        assert!(ensure_loopback_ws("ws://example.com/devtools").is_err());
        assert!(ensure_loopback_ws("ws://127.0.0.1/foo").is_ok());
    }

    #[test]
    fn launch_url_allows_data_and_loopback() {
        assert!(ensure_allowed_launch_url("data:text/html,<p>x</p>").is_ok());
        assert!(ensure_allowed_launch_url("http://127.0.0.1:8080/").is_ok());
        assert!(ensure_allowed_launch_url("http://localhost:3000/path").is_ok());
        assert!(ensure_allowed_launch_url("https://[::1]:8443/").is_ok());
        assert!(ensure_allowed_launch_url("http://example.com/").is_err());
    }

    #[test]
    fn urls_equivalent_trailing_slash() {
        assert!(urls_equivalent(
            "http://127.0.0.1:8080/",
            "http://127.0.0.1:8080"
        ));
    }

    #[test]
    fn png_magic_checked() {
        assert!(ensure_png(b"\x89PNG\r\n\x1a\n").is_ok());
        assert!(ensure_png(b"not-png").is_err());
    }

    #[test]
    fn format_exception_includes_description() {
        let details = json!({
            "text": "Uncaught",
            "exception": {"description": "Error: boom"}
        });
        assert!(format_exception(&details).contains("boom"));
    }

    #[test]
    fn take_cdp_result_success_and_ignores_events() -> Result<()> {
        let event = json!({"method":"Page.loadEventFired","params":{}});
        assert!(take_cdp_result(&event, 1)?.is_none());

        let ok = json!({"id": 2, "result": {"value": 7}});
        assert_eq!(take_cdp_result(&ok, 2)?.unwrap()?, json!({"value": 7}));
        Ok(())
    }

    #[test]
    fn take_cdp_result_error() -> Result<()> {
        let err = json!({"id": 3, "error": {"message": "nope"}});
        let out = take_cdp_result(&err, 3)?.expect("expected response");
        assert!(out.is_err());
        assert!(out.unwrap_err().to_string().contains("nope"));
        Ok(())
    }

    #[test]
    fn session_call_success_ignores_events() -> Result<()> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().expect("accept");
            let mut ws = tungstenite::accept(stream).expect("websocket accept");
            let req = match ws.read() {
                Ok(Message::Text(t)) => t,
                _ => return,
            };
            let id = serde_json::from_str::<Value>(&req)
                .ok()
                .and_then(|v| v.get("id").and_then(Value::as_u64))
                .unwrap_or(1);
            ws.send(Message::Text(
                json!({"method":"Page.loadEventFired","params":{}})
                    .to_string()
                    .into(),
            ))
            .ok();
            ws.send(Message::Text(
                json!({"id": id, "result": {"ok": true}}).to_string().into(),
            ))
            .ok();
        });
        let mut session = Session::connect(&format!("ws://127.0.0.1:{}", addr.port()))?;
        let result = session.call_with_deadline("Test.ping", json!({}), Duration::from_secs(2))?;
        assert_eq!(result.get("ok"), Some(&json!(true)));
        assert!(session.errors().is_empty());
        let _ = server.join();
        Ok(())
    }

    #[test]
    fn record_exception_thrown_description() {
        let mut errors = Vec::new();
        record_cdp_event(
            &mut errors,
            &json!({
                "method": "Runtime.exceptionThrown",
                "params": {
                    "exceptionDetails": {
                        "text": "Uncaught",
                        "exception": {"description": "Error: boom"}
                    }
                }
            }),
        );
        assert_eq!(errors.len(), 1);
        assert!(errors[0].contains("boom"));
    }

    #[test]
    fn record_console_error_ignores_non_error() {
        let mut errors = Vec::new();
        record_cdp_event(
            &mut errors,
            &json!({
                "method": "Runtime.consoleAPICalled",
                "params": {
                    "type": "log",
                    "args": [{"type": "string", "value": "noise"}]
                }
            }),
        );
        assert!(errors.is_empty());
        record_cdp_event(
            &mut errors,
            &json!({
                "method": "Runtime.consoleAPICalled",
                "params": {
                    "type": "error",
                    "args": [
                        {"type": "string", "value": "failed"},
                        {"type": "number", "value": 42}
                    ]
                }
            }),
        );
        assert_eq!(errors, vec!["failed 42".to_string()]);
    }

    #[test]
    fn captured_errors_respect_count_and_char_limits() {
        let mut errors = Vec::new();
        let long: String = "x".repeat(MAX_ERROR_CHARS + 64);
        push_captured_error(&mut errors, long);
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].chars().count(), MAX_ERROR_CHARS);

        errors.clear();
        for i in 0..(MAX_CAPTURED_ERRORS + 8) {
            push_captured_error(&mut errors, format!("err-{i}"));
        }
        assert_eq!(errors.len(), MAX_CAPTURED_ERRORS);
        assert_eq!(errors[0], "err-0");
        assert_eq!(
            errors[MAX_CAPTURED_ERRORS - 1],
            format!("err-{}", MAX_CAPTURED_ERRORS - 1)
        );
    }

    #[test]
    fn session_call_accumulates_exception_and_console_error() -> Result<()> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().expect("accept");
            let mut ws = tungstenite::accept(stream).expect("websocket accept");
            let req = match ws.read() {
                Ok(Message::Text(t)) => t,
                _ => return,
            };
            let id = serde_json::from_str::<Value>(&req)
                .ok()
                .and_then(|v| v.get("id").and_then(Value::as_u64))
                .unwrap_or(1);
            ws.send(Message::Text(
                json!({
                    "method": "Runtime.exceptionThrown",
                    "params": {
                        "exceptionDetails": {
                            "text": "Uncaught",
                            "exception": {"description": "Error: page-fault"}
                        }
                    }
                })
                .to_string()
                .into(),
            ))
            .ok();
            ws.send(Message::Text(
                json!({
                    "method": "Runtime.consoleAPICalled",
                    "params": {
                        "type": "warning",
                        "args": [{"type": "string", "value": "skip-me"}]
                    }
                })
                .to_string()
                .into(),
            ))
            .ok();
            ws.send(Message::Text(
                json!({
                    "method": "Runtime.consoleAPICalled",
                    "params": {
                        "type": "error",
                        "args": [{"type": "string", "value": "console-fault"}]
                    }
                })
                .to_string()
                .into(),
            ))
            .ok();
            ws.send(Message::Text(
                json!({"id": id, "result": {"ok": true}}).to_string().into(),
            ))
            .ok();
        });
        let mut session = Session::connect(&format!("ws://127.0.0.1:{}", addr.port()))?;
        let result = session.call_with_deadline("Test.ping", json!({}), Duration::from_secs(2))?;
        assert_eq!(result.get("ok"), Some(&json!(true)));
        assert_eq!(session.errors().len(), 2);
        assert!(session.errors()[0].contains("page-fault"));
        assert_eq!(session.errors()[1], "console-fault");
        let _ = server.join();
        Ok(())
    }

    #[test]
    fn session_call_times_out_without_reply() -> Result<()> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().expect("accept");
            let _server_ws = tungstenite::accept(stream).expect("websocket accept");
            // Deliberately never send a CDP reply.
            thread::sleep(Duration::from_secs(2));
        });
        let ws_url = format!("ws://127.0.0.1:{}", addr.port());
        let mut session = Session::connect(&ws_url)?;
        let err = session
            .call_with_deadline("Page.enable", json!({}), Duration::from_millis(400))
            .unwrap_err();
        assert!(err.to_string().contains("timed out"));
        let _ = server.join();
        Ok(())
    }

    #[test]
    #[ignore = "requires local Chrome/Chromium and is slow"]
    fn chrome_launch_eval_and_capture() -> Result<()> {
        let mut chrome = Chrome::launch("data:text/html,<h1>mauri</h1>")?;
        let title = chrome.eval("document.title")?;
        assert_eq!(title, "");
        let tag = chrome.eval("document.querySelector('h1')?.textContent")?;
        assert_eq!(tag, "mauri");
        let png = chrome.capture()?;
        assert!(png.len() > 32);
        Ok(())
    }
}
