//! Local static preview of a project's `dist/` over loopback HTTP.
//! Uses only `std` and `anyhow`. Path confinement goes through [`crate::project::Project::resolve`].

use anyhow::{bail, Context, Result};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::time::Duration;

const READ_TIMEOUT: Duration = Duration::from_secs(2);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REQUEST_LINE: usize = 8 * 1024;
const MAX_HEADER_BYTES: usize = 48 * 1024;

use crate::project::Project;
use std::{
    sync::{mpsc, Arc},
    thread,
};

/// A preview belongs to the CLI process or to one stdio session. Only the
/// CLI writes a URL to stdout. Dropping the handle closes the listener.
pub struct Preview {
    pub url: String,
    stop: mpsc::Sender<()>,
    listener: Option<thread::JoinHandle<Result<()>>>,
}

impl Preview {
    pub fn start(project: &Project, port: u16) -> Result<Self> {
        let project = Arc::new(Project::open(project.root())?);
        let listener = TcpListener::bind(("127.0.0.1", port))
            .with_context(|| format!("bind 127.0.0.1:{port}"))?;
        let url = format!("http://{}", listener.local_addr()?);
        listener.set_nonblocking(true)?;
        let (stop, rx) = mpsc::channel();
        let worker = thread::spawn(move || {
            loop {
                if rx.try_recv().is_ok() {
                    return Ok(());
                }
                match listener.accept() {
                    Ok((stream, _)) => {
                        // Allow preconnected browsers without unbounded worker growth.
                        if Arc::strong_count(&project) > 32 {
                            continue;
                        }
                        let project = Arc::clone(&project);
                        thread::spawn(move || {
                            let _ = handle_connection(stream, &project);
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        if rx.recv_timeout(Duration::from_millis(12)).is_ok() {
                            return Ok(());
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(e) => return Err(e.into()),
                }
            }
        });
        Ok(Self {
            url,
            stop,
            listener: Some(worker),
        })
    }
    fn wait(&mut self) -> Result<()> {
        if let Some(handle) = self.listener.take() {
            handle
                .join()
                .map_err(|_| anyhow::anyhow!("preview thread failed"))??;
        }
        Ok(())
    }
}
impl Drop for Preview {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        let _ = self.wait();
    }
}
pub fn serve(project: &Project, port: u16) -> Result<()> {
    let mut preview = Preview::start(project, port)?;
    writeln!(std::io::stdout(), "{}", preview.url)?;
    std::io::stdout().flush()?;
    preview.wait()
}

fn handle_connection(mut stream: TcpStream, project: &crate::project::Project) -> Result<()> {
    // Some targets inherit O_NONBLOCK from the listening socket. Large WASM writes must wait for the reader.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(READ_TIMEOUT))?;
    stream.set_write_timeout(Some(WRITE_TIMEOUT))?;

    let head = match read_http_head(&mut stream) {
        Ok(bytes) => bytes,
        Err(_) => return Ok(()),
    };
    let (method, target) = match parse_request_line(&head) {
        Ok(pair) => pair,
        Err(_) => {
            let _ = write_status(&mut stream, 400, "Bad Request", None, &[]);
            return Ok(());
        }
    };

    match method.as_str() {
        "GET" | "HEAD" => {}
        _ => {
            let _ = write_status(
                &mut stream,
                405,
                "Method Not Allowed",
                Some("Allow: GET, HEAD\r\n"),
                &[],
            );
            return Ok(());
        }
    }

    let rel = match target_to_dist_rel(&target) {
        Some(rel) => rel,
        None => {
            let _ = write_status(&mut stream, 404, "Not Found", None, &[]);
            return Ok(());
        }
    };

    let path = match project.resolve(&rel) {
        Ok(path) => path,
        Err(_) => {
            let _ = write_status(&mut stream, 404, "Not Found", None, &[]);
            return Ok(());
        }
    };

    let meta = match std::fs::metadata(&path) {
        Ok(meta) if meta.is_file() => meta,
        _ => {
            let _ = write_status(&mut stream, 404, "Not Found", None, &[]);
            return Ok(());
        }
    };

    let mime = mime_for(&path);
    let extra = format!(
        "Content-Type: {mime}\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\n"
    );

    if method == "HEAD" {
        let _ = write_head_only(&mut stream, 200, "OK", &extra, meta.len());
        return Ok(());
    }

    let body = match project.read(&rel) {
        Ok(body) => body,
        Err(_) => {
            let _ = write_status(&mut stream, 404, "Not Found", None, &[]);
            return Ok(());
        }
    };
    write_status(&mut stream, 200, "OK", Some(&extra), &body)?;
    Ok(())
}

fn read_http_head(stream: &mut TcpStream) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 512];
    loop {
        if buf.len() > MAX_REQUEST_LINE + MAX_HEADER_BYTES {
            bail!("request too large");
        }
        let n = match stream.read(&mut chunk) {
            Ok(0) => bail!("connection closed"),
            Ok(n) => n,
            Err(err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                bail!("read timeout");
            }
            Err(err) => return Err(err.into()),
        };
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = find_header_end(&buf) {
            if end > MAX_REQUEST_LINE + MAX_HEADER_BYTES {
                bail!("headers too large");
            }
            buf.truncate(end);
            return Ok(buf);
        }
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4)
}

fn parse_request_line(head: &[u8]) -> Result<(String, String)> {
    let end = head
        .windows(2)
        .position(|w| w == b"\r\n")
        .ok_or_else(|| anyhow::anyhow!("missing request line"))?;
    if end > MAX_REQUEST_LINE {
        bail!("request line too long");
    }
    let line = std::str::from_utf8(&head[..end]).context("request line utf-8")?;
    let mut parts = line.split(' ');
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    let version = parts.next().unwrap_or_default();
    if method.is_empty()
        || target.is_empty()
        || !version.starts_with("HTTP/")
        || parts.next().is_some()
    {
        bail!("malformed request line");
    }
    Ok((method.to_string(), target.to_string()))
}

/// Map an HTTP target (path + optional query) to a project-relative `dist/...` path.
fn target_to_dist_rel(target: &str) -> Option<String> {
    let path = target.split_once('?').map(|(p, _)| p).unwrap_or(target);
    if !path.starts_with('/') {
        return None;
    }
    let decoded = percent_decode_path(path)?;
    let trimmed = decoded.strip_prefix('/')?;
    let file = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };
    if file.split('/').any(|seg| seg.is_empty()) {
        return None;
    }
    Some(format!("dist/{file}"))
}

fn percent_decode_path(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                if i + 2 >= bytes.len() {
                    return None;
                }
                let hi = from_hex(bytes[i + 1])?;
                let lo = from_hex(bytes[i + 2])?;
                out.push((hi << 4) | lo);
                i += 3;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    if out.contains(&0) {
        return None;
    }
    String::from_utf8(out).ok()
}

fn from_hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub(crate) fn mime_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" | "htm" => "text/html",
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "wasm" => "application/wasm",
        "css" => "text/css",
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "glb" => "model/gltf-binary",
        _ => "application/octet-stream",
    }
}

fn write_status(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    extra_headers: Option<&str>,
    body: &[u8],
) -> Result<()> {
    let mut msg = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    if let Some(extra) = extra_headers {
        msg.push_str(extra);
    }
    msg.push_str("\r\n");
    stream.write_all(msg.as_bytes())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    stream.flush()?;
    Ok(())
}

fn write_head_only(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    extra_headers: &str,
    content_length: u64,
) -> Result<()> {
    let msg = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Length: {content_length}\r\nConnection: close\r\n{extra_headers}\r\n"
    );
    stream.write_all(msg.as_bytes())?;
    stream.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Project;
    use std::io::Read;
    use std::net::TcpListener;
    use std::time::Duration;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open project");
        (dir, project)
    }

    fn write_dist(project: &Project, rel: &str, bytes: &[u8]) {
        let path = format!("dist/{rel}");
        if let Some(parent) = std::path::Path::new(&path).parent() {
            if parent != std::path::Path::new("") {
                std::fs::create_dir_all(project.root().join(parent)).expect("mkdir");
            }
        }
        project.write(&path, bytes).expect("write");
    }

    fn exchange(port: u16, request: &str) -> Vec<u8> {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        stream.flush().unwrap();
        let mut buf = Vec::new();
        let _ = stream.read_to_end(&mut buf);
        buf
    }

    fn status_line(resp: &[u8]) -> &str {
        let end = resp.windows(2).position(|w| w == b"\r\n").expect("crlf");
        std::str::from_utf8(&resp[..end]).expect("utf8")
    }

    fn header<'a>(resp: &'a [u8], name: &str) -> Option<&'a str> {
        let text = std::str::from_utf8(resp).ok()?;
        let (_, rest) = text.split_once("\r\n")?;
        let (headers, _) = rest.split_once("\r\n\r\n")?;
        for line in headers.split("\r\n") {
            if let Some((k, v)) = line.split_once(':') {
                if k.eq_ignore_ascii_case(name) {
                    return Some(v.trim());
                }
            }
        }
        None
    }

    fn body(resp: &[u8]) -> &[u8] {
        let i = resp.windows(4).position(|w| w == b"\r\n\r\n").expect("hdr");
        &resp[i + 4..]
    }

    #[test]
    fn percent_decode_rejects_bad_sequences() {
        assert_eq!(percent_decode_path("/ok%20x").as_deref(), Some("/ok x"));
        assert!(percent_decode_path("/%zz").is_none());
        assert!(percent_decode_path("/%a").is_none());
        assert!(percent_decode_path("/%00").is_none());
    }

    #[test]
    fn maps_root_and_strips_query() {
        assert_eq!(target_to_dist_rel("/").as_deref(), Some("dist/index.html"));
        assert_eq!(
            target_to_dist_rel("/?paused&renderer=auto").as_deref(),
            Some("dist/index.html")
        );
        assert_eq!(
            target_to_dist_rel("/game.wasm?v=1").as_deref(),
            Some("dist/game.wasm")
        );
        assert_eq!(
            target_to_dist_rel("/nested/a.mjs").as_deref(),
            Some("dist/nested/a.mjs")
        );
        assert!(target_to_dist_rel("game.wasm").is_none());
        assert!(target_to_dist_rel("//a").is_none());
    }

    #[test]
    fn mime_covers_preview_assets() {
        assert_eq!(mime_for(Path::new("x.mjs")), "text/javascript");
        assert_eq!(mime_for(Path::new("x.js")), "text/javascript");
        assert_eq!(mime_for(Path::new("x.html")), "text/html");
        assert_eq!(mime_for(Path::new("x.json")), "application/json");
        assert_eq!(mime_for(Path::new("x.wasm")), "application/wasm");
        assert_eq!(mime_for(Path::new("x.png")), "image/png");
        assert_eq!(mime_for(Path::new("x.webp")), "image/webp");
        assert_eq!(mime_for(Path::new("x.jpg")), "image/jpeg");
        assert_eq!(mime_for(Path::new("x.ogg")), "audio/ogg");
    }

    #[test]
    fn serves_get_head_query_and_404() {
        let (_dir, project) = temp_project();
        write_dist(&project, "index.html", b"ok");
        write_dist(&project, "game.wasm", b"\0asm");
        write_dist(&project, "nested/mod.mjs", b"export{}\n");
        std::fs::create_dir_all(project.root().join("dist/empty")).unwrap();

        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();

        std::thread::scope(|scope| {
            scope.spawn(|| {
                for _ in 0..8 {
                    let (stream, _) = listener.accept().unwrap();
                    handle_connection(stream, &project).unwrap();
                }
            });

            let get = exchange(port, "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            assert_eq!(status_line(&get), "HTTP/1.1 200 OK");
            assert_eq!(body(&get), b"ok");
            assert_eq!(header(&get, "Content-Type"), Some("text/html"));
            assert!(header(&get, "Access-Control-Allow-Origin").is_none());

            let queried = exchange(
                port,
                "GET /?paused&renderer=webgpu HTTP/1.1\r\nHost: x\r\n\r\n",
            );
            assert_eq!(body(&queried), b"ok");

            let head = exchange(port, "HEAD /game.wasm HTTP/1.1\r\nHost: x\r\n\r\n");
            assert_eq!(status_line(&head), "HTTP/1.1 200 OK");
            assert!(body(&head).is_empty());
            assert_eq!(header(&head, "Content-Length"), Some("4"));
            assert_eq!(header(&head, "Content-Type"), Some("application/wasm"));

            let mjs = exchange(port, "GET /nested/mod.mjs HTTP/1.1\r\nHost: x\r\n\r\n");
            assert_eq!(header(&mjs, "Content-Type"), Some("text/javascript"));
            assert_eq!(body(&mjs), b"export{}\n");

            let encoded = exchange(port, "GET /nested%2Fmod.mjs HTTP/1.1\r\nHost: x\r\n\r\n");
            assert_eq!(body(&encoded), b"export{}\n");

            let missing = exchange(port, "GET /nope HTTP/1.1\r\nHost: x\r\n\r\n");
            assert_eq!(status_line(&missing), "HTTP/1.1 404 Not Found");

            let dir_list = exchange(port, "GET /empty/ HTTP/1.1\r\nHost: x\r\n\r\n");
            assert_eq!(status_line(&dir_list), "HTTP/1.1 404 Not Found");

            let bad_method = exchange(port, "POST / HTTP/1.1\r\nHost: x\r\n\r\n");
            assert_eq!(status_line(&bad_method), "HTTP/1.1 405 Method Not Allowed");
        });
    }

    #[test]
    fn rejects_traversal_and_symlinks_via_resolve() {
        let (dir, project) = temp_project();
        write_dist(&project, "index.html", b"safe");
        std::fs::write(dir.path().join("secret.txt"), b"secret").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                dir.path().join("secret.txt"),
                project.root().join("dist/leak"),
            )
            .unwrap();
        }

        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let accepts = if cfg!(unix) { 3 } else { 2 };
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for _ in 0..accepts {
                    let (stream, _) = listener.accept().unwrap();
                    let _ = handle_connection(stream, &project);
                }
            });

            let trav = exchange(port, "GET /../secret.txt HTTP/1.1\r\nHost: x\r\n\r\n");
            assert_eq!(status_line(&trav), "HTTP/1.1 404 Not Found");
            assert!(!body(&trav).windows(6).any(|w| w == b"secret"));

            #[cfg(unix)]
            {
                let leak = exchange(port, "GET /leak HTTP/1.1\r\nHost: x\r\n\r\n");
                assert_eq!(status_line(&leak), "HTTP/1.1 404 Not Found");
            }

            let ok = exchange(port, "GET / HTTP/1.1\r\nHost: x\r\n\r\n");
            assert_eq!(body(&ok), b"safe");
        });
    }

    #[test]
    fn preconnect_timeout_does_not_block_next_accept() {
        let (_dir, project) = temp_project();
        write_dist(&project, "index.html", b"live");

        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let started = std::sync::OnceLock::new();

        std::thread::scope(|scope| {
            scope.spawn(|| {
                // Mimic accept_loop: handle each connection on its own thread.
                for _ in 0..2 {
                    let (stream, _) = listener.accept().unwrap();
                    let _ = started.set(());
                    let project = &project;
                    scope.spawn(move || {
                        let _ = handle_connection(stream, project);
                    });
                }
            });

            // Chrome-style preconnect: TCP open, no bytes.
            let _idle = TcpStream::connect(("127.0.0.1", port)).unwrap();
            while started.get().is_none() {
                std::thread::sleep(Duration::from_millis(5));
            }

            let begin = std::time::Instant::now();
            let resp = exchange(port, "GET / HTTP/1.1\r\nHost: x\r\n\r\n");
            assert!(
                begin.elapsed() < Duration::from_secs(1),
                "second accept blocked on idle preconnect"
            );
            assert_eq!(body(&resp), b"live");
        });
    }
}
