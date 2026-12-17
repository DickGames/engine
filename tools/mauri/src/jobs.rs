//! MCP background jobs: `job_start` / `job_status` / `job_cancel`.
//!
//! One active job, 16 retained entries,
//! 64 KiB log ring with cursor paging, process-group cancel on Unix, Drop waits on EOF.

use crate::project::Project;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::Duration;

const LOG_LIMIT: usize = 64 * 1024;
const PAGE_SIZE: usize = 8192;
const MAX_JOBS: usize = 16;
const POLL: Duration = Duration::from_millis(20);
const SAFE_INTEGER_MAX: u64 = (1 << 53) - 1;

/// Per-MCP-session job table. Drop cancels running work and joins workers.
#[derive(Default)]
pub struct Jobs {
    order: Vec<String>,
    entries: HashMap<String, JobEntry>,
}

struct JobEntry {
    shared: Arc<Mutex<JobShared>>,
    worker: Option<JoinHandle<()>>,
}

struct JobShared {
    child: Option<Child>,
    state: JobState,
    code: Option<i32>,
    log: String,
    offset: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum JobState {
    Running,
    Cancelling,
    Succeeded,
    Failed,
    Cancelled,
}

impl JobState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Cancelling => "cancelling",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    fn is_active(self) -> bool {
        matches!(self, Self::Running | Self::Cancelling)
    }
}

/// Dispatch `job_start`, `job_status`, or `job_cancel`.
pub fn call(p: &Project, jobs: &mut Jobs, name: &str, args: &Value) -> Result<Value> {
    match name {
        "job_start" => jobs.start(p, args),
        "job_status" => jobs.status_from_args(args),
        "job_cancel" => jobs.cancel_from_args(args),
        _ => bail!("unknown job tool {name}"),
    }
}

impl Jobs {
    fn start(&mut self, p: &Project, args: &Value) -> Result<Value> {
        let object = args.as_object().context("expected object arguments")?;
        let operation = object
            .get("operation")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Expected build, import or test"))?;
        let tool = match operation {
            "build" => "game_build",
            "test" => "game_test",
            "import" => "asset_import",
            _ => bail!("Expected build, import or test"),
        };

        if self.any_active() {
            bail!("Another job is active");
        }

        let payload = match operation {
            "import" => {
                let path = object
                    .get("path")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| anyhow!("Expected path"))?;
                crate::common::source_path(path)?;
                let _ = p.resolve(path)?;
                let mut map = serde_json::Map::new();
                map.insert("path".into(), Value::String(path.to_string()));
                if let Some(name) = object.get("name").and_then(Value::as_str) {
                    map.insert("name".into(), Value::String(name.to_string()));
                }
                Value::Object(map)
            }
            _ => json!({}),
        };

        while self.entries.len() >= MAX_JOBS {
            self.evict_oldest()?;
        }

        let id = random_uuid()?;
        let exe = std::env::current_exe().context("resolve current mauri executable")?;
        let args_json = serde_json::to_string(&payload).context("serialize job arguments")?;

        let mut cmd = Command::new(&exe);
        cmd.arg("call")
            .arg(tool)
            .arg(p.root())
            .arg(&args_json)
            .current_dir(p.root())
            .env("ENGINE_MCP_JOB", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure_group(&mut cmd);

        let mut child = cmd
            .spawn()
            .with_context(|| format!("spawn {} call {tool}", exe.display()))?;
        let stdout = child.stdout.take().context("job stdout pipe")?;
        let stderr = child.stderr.take().context("job stderr pipe")?;

        let shared = Arc::new(Mutex::new(JobShared {
            child: Some(child),
            state: JobState::Running,
            code: None,
            log: String::new(),
            offset: 0,
        }));

        let worker = spawn_worker(shared.clone(), stdout, stderr);
        self.order.push(id.clone());
        self.entries.insert(
            id.clone(),
            JobEntry {
                shared,
                worker: Some(worker),
            },
        );
        Ok(json!({ "job": id, "state": "running" }))
    }

    fn status_from_args(&self, args: &Value) -> Result<Value> {
        let id = require_job_id(args)?;
        let cursor = parse_cursor(args)?;
        self.status(id, cursor)
    }

    fn cancel_from_args(&mut self, args: &Value) -> Result<Value> {
        let id = require_job_id(args)?.to_string();
        self.cancel(&id)
    }

    fn status(&self, id: &str, cursor: usize) -> Result<Value> {
        let entry = self.entries.get(id).ok_or_else(|| anyhow!("Unknown job"))?;
        let guard = lock(&entry.shared);
        page_status(id, &guard, cursor)
    }

    fn cancel(&mut self, id: &str) -> Result<Value> {
        let entry = self.entries.get(id).ok_or_else(|| anyhow!("Unknown job"))?;
        {
            let mut guard = lock(&entry.shared);
            if guard.state == JobState::Running {
                guard.state = JobState::Cancelling;
                terminate_group(&mut guard)?;
            }
        }
        self.status(id, 0)
    }

    fn any_active(&self) -> bool {
        self.entries.values().any(|entry| {
            let guard = lock(&entry.shared);
            guard.state.is_active()
        })
    }

    fn evict_oldest(&mut self) -> Result<()> {
        let Some(old) = self.order.first().cloned() else {
            return Ok(());
        };
        self.order.remove(0);
        if let Some(mut entry) = self.entries.remove(&old) {
            {
                let mut guard = lock(&entry.shared);
                if guard.state.is_active() {
                    guard.state = JobState::Cancelling;
                    let _ = terminate_group(&mut guard);
                }
            }
            join_worker(&mut entry);
        }
        Ok(())
    }

    fn shutdown_all(&mut self) {
        let ids: Vec<String> = self.order.clone();
        for id in ids {
            let _ = self.cancel(&id);
        }
        for entry in self.entries.values_mut() {
            join_worker(entry);
        }
        self.entries.clear();
        self.order.clear();
    }
}

impl Drop for Jobs {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

fn spawn_worker(
    shared: Arc<Mutex<JobShared>>,
    stdout: impl Read + Send + 'static,
    stderr: impl Read + Send + 'static,
) -> JoinHandle<()> {
    thread::spawn(move || {
        let out = {
            let shared = shared.clone();
            thread::spawn(move || pump_stream(stdout, &shared))
        };
        let err = {
            let shared = shared.clone();
            thread::spawn(move || pump_stream(stderr, &shared))
        };

        loop {
            {
                let mut guard = lock(&shared);
                if let Some(status) = try_reap(&mut guard) {
                    finalize(&mut guard, status);
                    break;
                }
            }
            thread::sleep(POLL);
        }

        let _ = out.join();
        let _ = err.join();
    })
}

fn pump_stream(mut stream: impl Read, shared: &Arc<Mutex<JobShared>>) {
    let mut buf = [0u8; 4096];
    loop {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let chunk = String::from_utf8_lossy(&buf[..n]);
                let mut guard = lock(shared);
                append_log(&mut guard, &chunk);
            }
            Err(_) => break,
        }
    }
}

fn append_log(shared: &mut JobShared, chunk: &str) {
    shared.log.push_str(chunk);
    if shared.log.len() > LOG_LIMIT {
        let drop_n = shared.log.len() - LOG_LIMIT;
        shared.log = shared.log[drop_n..].to_string();
        shared.offset += drop_n;
    }
}

fn try_reap(shared: &mut JobShared) -> Option<ExitStatus> {
    let child = shared.child.as_mut()?;
    match child.try_wait() {
        Ok(Some(status)) => {
            shared.child = None;
            Some(status)
        }
        Ok(None) => None,
        Err(_) => {
            shared.child = None;
            None
        }
    }
}

fn finalize(shared: &mut JobShared, status: ExitStatus) {
    shared.code = status.code();
    shared.state = if shared.state == JobState::Cancelling {
        JobState::Cancelled
    } else if status.success() {
        JobState::Succeeded
    } else {
        JobState::Failed
    };
}

fn page_status(id: &str, shared: &JobShared, cursor: usize) -> Result<Value> {
    let end = shared.offset + shared.log.len();
    let start = shared.offset.max(cursor.min(end));
    let local = start - shared.offset;
    let page_end = (local + PAGE_SIZE).min(shared.log.len());
    let log = shared.log[local..page_end].to_string();
    let next = start + log.len();
    Ok(json!({
        "job": id,
        "state": shared.state.as_str(),
        "code": shared.code,
        "start": start,
        "cursor": next,
        "log": log,
        "more": next < end,
    }))
}

fn require_job_id(args: &Value) -> Result<&str> {
    args.get("job")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Unknown job"))
}

fn parse_cursor(args: &Value) -> Result<usize> {
    match args.get("cursor") {
        None | Some(Value::Null) => Ok(0),
        Some(Value::Number(n)) => {
            let Some(v) = n.as_u64() else {
                bail!("Invalid log cursor");
            };
            if v > SAFE_INTEGER_MAX {
                bail!("Invalid log cursor");
            }
            Ok(v as usize)
        }
        _ => bail!("Invalid log cursor"),
    }
}

fn configure_group(cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let _ = cmd;
}

fn terminate_group(shared: &mut JobShared) -> Result<()> {
    let Some(child) = shared.child.as_mut() else {
        return Ok(());
    };
    #[cfg(unix)]
    {
        let pid = child.id() as i32;
        let rc = unsafe { libc::kill(-pid, libc::SIGTERM) };
        if rc != 0 {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() != Some(libc::ESRCH) {
                return Err(err).context("signal job process group");
            }
        }
    }
    #[cfg(windows)]
    {
        child.kill().context("kill job process")?;
    }
    #[cfg(not(any(unix, windows)))]
    {
        child.kill().context("kill job process")?;
    }
    let _ = child;
    Ok(())
}

fn join_worker(entry: &mut JobEntry) {
    if let Some(handle) = entry.worker.take() {
        let _ = handle.join();
    }
}

fn lock(shared: &Arc<Mutex<JobShared>>) -> MutexGuard<'_, JobShared> {
    shared
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn random_uuid() -> Result<String> {
    let mut bytes = [0u8; 16];
    fill_entropy(&mut bytes)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15]
    ))
}

fn fill_entropy(buf: &mut [u8]) -> Result<()> {
    #[cfg(unix)]
    {
        std::fs::File::open("/dev/urandom")
            .context("open /dev/urandom")?
            .read_exact(buf)
            .context("read /dev/urandom")?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        use std::collections::hash_map::RandomState;
        use std::hash::{BuildHasher, Hasher};
        for chunk in buf.chunks_mut(8) {
            let mut hasher = RandomState::new().build_hasher();
            hasher.write_u64(0x6a6f6273);
            let mixed = hasher.finish().to_le_bytes();
            chunk.copy_from_slice(&mixed[..chunk.len()]);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Stdio;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    fn insert_finished(jobs: &mut Jobs, id: &str, log: &str, offset: usize) {
        let shared = Arc::new(Mutex::new(JobShared {
            child: None,
            state: JobState::Succeeded,
            code: Some(0),
            log: log.to_string(),
            offset,
        }));
        jobs.order.push(id.to_string());
        jobs.entries.insert(
            id.to_string(),
            JobEntry {
                shared,
                worker: None,
            },
        );
    }

    #[test]
    fn page_respects_offset_and_page_size() {
        let mut jobs = Jobs::default();
        let body = "a".repeat(10_000);
        insert_finished(&mut jobs, "j1", &body, 100);
        let page = jobs.status("j1", 100).unwrap();
        assert_eq!(page["start"], 100);
        assert_eq!(page["cursor"], 100 + PAGE_SIZE);
        assert_eq!(page["log"].as_str().unwrap().len(), PAGE_SIZE);
        assert_eq!(page["more"], true);

        let tail = jobs.status("j1", 100 + body.len() - 4).unwrap();
        assert_eq!(tail["log"], "aaaa");
        assert_eq!(tail["more"], false);
    }

    #[test]
    fn append_log_trims_to_limit() {
        let mut shared = JobShared {
            child: None,
            state: JobState::Running,
            code: None,
            log: String::new(),
            offset: 0,
        };
        append_log(&mut shared, &"x".repeat(LOG_LIMIT + 50));
        assert_eq!(shared.log.len(), LOG_LIMIT);
        assert_eq!(shared.offset, 50);
    }

    #[test]
    fn call_rejects_bad_start_and_unknown_status() {
        let (_dir, project) = temp_project();
        let mut jobs = Jobs::default();
        let err = call(
            &project,
            &mut jobs,
            "job_start",
            &json!({ "operation": "deploy" }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Expected build, import or test"));

        let err = call(
            &project,
            &mut jobs,
            "job_start",
            &json!({ "operation": "import" }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Expected path"));

        let err = call(
            &project,
            &mut jobs,
            "job_status",
            &json!({ "job": "missing" }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Unknown job"));

        let err = call(
            &project,
            &mut jobs,
            "job_status",
            &json!({ "job": "x", "cursor": -1 }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Invalid log cursor"));
    }

    #[test]
    fn uuid_is_version_four_shaped() {
        let id = random_uuid().unwrap();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        let variant = u8::from_str_radix(&id[19..20], 16).unwrap();
        assert!(variant == 8 || variant == 9 || variant == 10 || variant == 11);
    }

    #[cfg(unix)]
    #[test]
    fn cancel_stops_process_group_and_drop_joins() {
        let mut jobs = Jobs::default();
        let mut cmd = Command::new("/bin/sleep");
        cmd.arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure_group(&mut cmd);
        let mut child = cmd.spawn().expect("spawn sleep");
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let shared = Arc::new(Mutex::new(JobShared {
            child: Some(child),
            state: JobState::Running,
            code: None,
            log: String::new(),
            offset: 0,
        }));
        let worker = spawn_worker(shared.clone(), stdout, stderr);
        let id = "sleep-job".to_string();
        jobs.order.push(id.clone());
        jobs.entries.insert(
            id.clone(),
            JobEntry {
                shared,
                worker: Some(worker),
            },
        );

        let cancelled = jobs.cancel(&id).unwrap();
        assert_eq!(cancelled["state"], "cancelling");

        let mut terminal = None;
        for _ in 0..200 {
            let page = jobs.status(&id, 0).unwrap();
            let state = page["state"].as_str().unwrap();
            if state == "cancelled" || state == "failed" {
                terminal = Some(state.to_string());
                break;
            }
            thread::sleep(POLL);
        }
        assert_eq!(terminal.as_deref(), Some("cancelled"));

        let cursor = jobs.status(&id, 0).unwrap()["cursor"].as_u64().unwrap() as usize;
        let after = jobs.status(&id, cursor).unwrap();
        assert_eq!(after["log"], "");

        drop(jobs);
    }

    #[cfg(unix)]
    #[test]
    fn second_start_rejected_while_active() {
        let (_dir, project) = temp_project();
        let mut jobs = Jobs::default();
        let mut cmd = Command::new("/bin/sleep");
        cmd.arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure_group(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let shared = Arc::new(Mutex::new(JobShared {
            child: Some(child),
            state: JobState::Running,
            code: None,
            log: String::new(),
            offset: 0,
        }));
        let worker = spawn_worker(shared.clone(), stdout, stderr);
        jobs.order.push("busy".into());
        jobs.entries.insert(
            "busy".into(),
            JobEntry {
                shared,
                worker: Some(worker),
            },
        );

        let err = call(
            &project,
            &mut jobs,
            "job_start",
            &json!({ "operation": "build" }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Another job is active"));
        drop(jobs);
    }
}
