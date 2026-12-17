//! Newline-delimited JSON-RPC 2.0 stdio transport for MCP-style tool hosts.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{self, BufRead, Write};

const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;
const PROTOCOL_VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/// Run the MCP stdio loop until EOF. `tools` must be a JSON array of `{name, description, inputSchema}`.
pub fn serve(
    mut input: impl BufRead,
    mut output: impl Write,
    tools: Value,
    mut call: impl FnMut(&str, Value) -> Result<Value>,
) -> Result<()> {
    let tools = match tools {
        Value::Array(items) => items,
        _ => return Err(anyhow!("tools must be a JSON array")),
    };

    let mut line_buf = Vec::with_capacity(4096);
    loop {
        match read_line_limited(&mut input, &mut line_buf)? {
            LineRead::Eof => break,
            LineRead::Overlong => continue,
            LineRead::Line(bytes) => {
                if bytes.is_empty() {
                    continue;
                }
                let text = match std::str::from_utf8(&bytes) {
                    Ok(s) => s,
                    Err(_) => {
                        write_message(
                            &mut output,
                            &error_response(Value::Null, -32700, "Parse error"),
                        )?;
                        continue;
                    }
                };
                let req: Value = match serde_json::from_str(text) {
                    Ok(v) => v,
                    Err(_) => {
                        write_message(
                            &mut output,
                            &error_response(Value::Null, -32700, "Parse error"),
                        )?;
                        continue;
                    }
                };
                handle_request(&req, &tools, &mut call, &mut output)?;
            }
        }
    }
    Ok(())
}

enum LineRead {
    Eof,
    Overlong,
    Line(Vec<u8>),
}

fn read_line_limited(reader: &mut impl BufRead, scratch: &mut Vec<u8>) -> io::Result<LineRead> {
    scratch.clear();
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(if scratch.is_empty() {
                LineRead::Eof
            } else {
                LineRead::Line(std::mem::take(scratch))
            });
        }
        let n = buf.iter().position(|b| *b == b'\n').unwrap_or(buf.len());
        let end = n < buf.len();
        if scratch.len() + n > MAX_LINE_BYTES {
            reader.skip_until(b'\n')?;
            scratch.clear();
            return Ok(LineRead::Overlong);
        }
        scratch.extend_from_slice(&buf[..n]);
        reader.consume(n + usize::from(end));
        if end {
            if scratch.last() == Some(&b'\r') {
                scratch.pop();
            }
            return Ok(LineRead::Line(std::mem::take(scratch)));
        }
    }
}

fn handle_request(
    req: &Value,
    tools: &[Value],
    call: &mut impl FnMut(&str, Value) -> Result<Value>,
    output: &mut impl Write,
) -> Result<()> {
    let obj = match req.as_object() {
        Some(o) => o,
        None => {
            write_message(
                output,
                &error_response(Value::Null, -32600, "Invalid Request"),
            )?;
            return Ok(());
        }
    };

    if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        let id = obj.get("id").cloned().unwrap_or(Value::Null);
        write_message(output, &error_response(id, -32600, "Invalid Request"))?;
        return Ok(());
    }

    if !obj.contains_key("id") {
        return Ok(());
    }

    let id = obj.get("id").cloned().unwrap_or(Value::Null);
    let method = match obj.get("method").and_then(Value::as_str) {
        Some(m) => m,
        None => {
            write_message(output, &error_response(id, -32600, "Invalid Request"))?;
            return Ok(());
        }
    };

    let params = obj.get("params").cloned().unwrap_or(Value::Null);

    let reply = if method == "initialize" {
        ok_response(id, initialize_result(&params))
    } else if method == "ping" {
        ok_response(id, json!({}))
    } else if method == "resources/templates/list" {
        ok_response(id, json!({ "resourceTemplates": [] }))
    } else if method == "resources/list" {
        match list_resources(call) {
            Ok(result) => ok_response(id, result),
            Err(err) => error_response(id, -32002, &error_message(err)),
        }
    } else if method == "resources/read" {
        match read_resource(&params, call) {
            Ok(result) => ok_response(id, result),
            Err(err) => error_response(id, -32002, &error_message(err)),
        }
    } else if method == "tools/list" {
        ok_response(id, json!({ "tools": tools }))
    } else if method == "tools/call" {
        match tool_call(tools, &params, call) {
            Ok(result) => ok_response(id, result),
            Err(ToolCallError::InvalidParams) => error_response(id, -32602, "Invalid params"),
            Err(ToolCallError::Failed(msg)) => ok_response(id, tool_error_result(&msg)),
        }
    } else {
        error_response(id, -32601, "Unknown method")
    };

    write_message(output, &reply)
}

enum ToolCallError {
    InvalidParams,
    Failed(String),
}

fn initialize_result(params: &Value) -> Value {
    let requested = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or("");
    let protocol_version = if PROTOCOL_VERSIONS.contains(&requested) {
        requested
    } else {
        PROTOCOL_VERSIONS[0]
    };
    json!({
        "protocolVersion": protocol_version,
        "capabilities": { "tools": {}, "resources": {} },
        "serverInfo": { "name": "mauri-mcp-transport", "version": "0.1.0" },
    })
}

fn tool_call(
    tools: &[Value],
    params: &Value,
    call: &mut impl FnMut(&str, Value) -> Result<Value>,
) -> std::result::Result<Value, ToolCallError> {
    let params_obj = params.as_object().ok_or(ToolCallError::InvalidParams)?;
    let name = params_obj
        .get("name")
        .and_then(Value::as_str)
        .ok_or(ToolCallError::InvalidParams)?;
    if !tools
        .iter()
        .any(|t| t.get("name").and_then(Value::as_str) == Some(name))
    {
        return Err(ToolCallError::Failed(format!("Unknown tool {name}")));
    }
    let arguments = params_obj
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if !arguments.is_object() && !arguments.is_null() {
        return Err(ToolCallError::InvalidParams);
    }
    let args = if arguments.is_null() {
        json!({})
    } else {
        arguments
    };

    call(name, args)
        .map(format_tool_result)
        .map_err(|err| ToolCallError::Failed(error_message(err)))
}

fn error_message(err: anyhow::Error) -> String {
    err.chain()
        .map(|e| e.to_string())
        .collect::<Vec<_>>()
        .join(": ")
}

fn format_tool_result(out: Value) -> Value {
    if let Value::Object(map) = &out {
        if let Some(content) = map.get("content") {
            if content.is_array() {
                return out;
            }
        }
    }
    let text = match out {
        Value::String(s) => s,
        other => other.to_string(),
    };
    json!({
        "content": [{ "type": "text", "text": text }],
    })
}

fn tool_error_result(message: &str) -> Value {
    json!({
        "isError": true,
        "content": [{ "type": "text", "text": message }],
    })
}

fn ok_response(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn error_response(id: Value, code: i32, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message },
    })
}

fn write_message(output: &mut impl Write, value: &Value) -> Result<()> {
    let mut line = serde_json::to_string(value).context("serialize reply")?;
    line.push('\n');
    output.write_all(line.as_bytes()).context("write reply")?;
    output.flush().context("flush reply")?;
    Ok(())
}

const SCHEMA_URI: &str = "engine://schema/scene";
const PROJECT_URI_PREFIX: &str = "engine://project/";

fn list_resources(call: &mut impl FnMut(&str, Value) -> Result<Value>) -> Result<Value> {
    let info = call("project_info", json!({}))?;
    let files = info
        .get("files")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("project_info.files must be an array"))?;

    let mut seen = HashSet::new();
    let mut resources = vec![json!({
        "uri": SCHEMA_URI,
        "name": "Scene and component schemas",
        "mimeType": "application/json",
    })];

    for entry in files {
        let Some(name) = entry.as_str() else {
            continue;
        };
        if !seen.insert(name.to_string()) {
            continue;
        }
        resources.push(json!({
            "uri": project_uri::from_path(name),
            "name": name,
            "mimeType": resource_mime(name),
        }));
    }

    Ok(json!({ "resources": resources }))
}

fn read_resource(
    params: &Value,
    call: &mut impl FnMut(&str, Value) -> Result<Value>,
) -> Result<Value> {
    let uri = params
        .get("uri")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Unknown resource URI"))?;

    let (text, mime_type) = if uri == SCHEMA_URI {
        let schema = call("scene_schema", json!({}))?;
        (schema.to_string(), "application/json")
    } else if let Some(path) = uri.strip_prefix(PROJECT_URI_PREFIX) {
        let rel = project_uri::decode_path(path)?;
        let content = call("read_file", json!({ "path": rel }))?;
        let text = match content {
            Value::String(s) => s,
            other => {
                bail!("read_file must return a string, got {other}");
            }
        };
        (text, resource_mime_uri(uri))
    } else {
        bail!("Unknown resource URI");
    };

    Ok(json!({
        "contents": [{
            "uri": uri,
            "text": text,
            "mimeType": mime_type,
        }],
    }))
}

fn resource_mime(name: &str) -> &'static str {
    if name.ends_with(".json") {
        "application/json"
    } else {
        "text/plain"
    }
}

fn resource_mime_uri(uri: &str) -> &'static str {
    if uri.contains("schema/") || uri.ends_with(".json") {
        "application/json"
    } else {
        "text/plain"
    }
}

mod percent {
    use anyhow::{bail, Result};

    /// encodeURIComponent-compatible: leave A-Z a-z 0-9 -_.!~*'() unescaped.
    pub fn encode(input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        for &b in input.as_bytes() {
            if is_unescaped(b) {
                out.push(b as char);
            } else {
                out.push('%');
                out.push(hex_upper(b >> 4));
                out.push(hex_upper(b & 0x0f));
            }
        }
        out
    }

    /// Strict UTF-8 percent-decoding. Rejects truncated hex, non-hex, and invalid UTF-8.
    pub fn decode(input: &str) -> Result<String> {
        let bytes = decode_bytes(input)?;
        String::from_utf8(bytes)
            .map_err(|_| anyhow::anyhow!("invalid UTF-8 in percent-decoded path"))
    }

    fn decode_bytes(input: &str) -> Result<Vec<u8>> {
        let raw = input.as_bytes();
        let mut out = Vec::with_capacity(raw.len());
        let mut i = 0;
        while i < raw.len() {
            match raw[i] {
                b'%' => {
                    if i + 2 >= raw.len() {
                        bail!("truncated percent-escape");
                    }
                    let hi = hex_nibble(raw[i + 1])?;
                    let lo = hex_nibble(raw[i + 2])?;
                    out.push((hi << 4) | lo);
                    i += 3;
                }
                b => {
                    out.push(b);
                    i += 1;
                }
            }
        }
        Ok(out)
    }

    fn is_unescaped(b: u8) -> bool {
        matches!(
            b,
            b'A'..=b'Z'
                | b'a'..=b'z'
                | b'0'..=b'9'
                | b'-'
                | b'_'
                | b'.'
                | b'!'
                | b'~'
                | b'*'
                | b'\''
                | b'('
                | b')'
        )
    }

    fn hex_upper(n: u8) -> char {
        match n {
            0..=9 => (b'0' + n) as char,
            10..=15 => (b'A' + (n - 10)) as char,
            _ => '0',
        }
    }

    fn hex_nibble(b: u8) -> Result<u8> {
        match b {
            b'0'..=b'9' => Ok(b - b'0'),
            b'a'..=b'f' => Ok(b - b'a' + 10),
            b'A'..=b'F' => Ok(b - b'A' + 10),
            _ => bail!("invalid percent-escape"),
        }
    }
}

mod project_uri {
    use super::percent;
    use anyhow::{bail, Result};

    pub fn from_path(path: &str) -> String {
        let encoded = path
            .split('/')
            .map(percent::encode)
            .collect::<Vec<_>>()
            .join("/");
        format!("{}{encoded}", super::PROJECT_URI_PREFIX)
    }

    /// Decode the path portion after `engine://project/`.
    /// Forbids empty segments, `..`, NUL, and escaped `/` (`%2F`).
    pub fn decode_path(encoded: &str) -> Result<String> {
        if encoded.is_empty() {
            bail!("Unknown resource URI");
        }
        let mut parts = Vec::new();
        for segment in encoded.split('/') {
            if segment.is_empty() {
                bail!("empty path segment");
            }
            let decoded = decode_segment(segment)?;
            if decoded == ".." {
                bail!("path traversal is not allowed");
            }
            parts.push(decoded);
        }
        Ok(parts.join("/"))
    }

    fn decode_segment(segment: &str) -> Result<String> {
        let text = percent::decode(segment)?;
        if text.contains('\0') {
            bail!("path must not contain NUL");
        }
        if text.contains('/') {
            bail!("escaped slash is not allowed");
        }
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn sample_tools() -> Value {
        json!([
            {
                "name": "echo",
                "description": "echo",
                "inputSchema": { "type": "object", "properties": { "x": { "type": "string" } } }
            }
        ])
    }

    fn exchange(
        input: &str,
        tools: Value,
        call: impl FnMut(&str, Value) -> Result<Value>,
    ) -> String {
        let mut out = Vec::new();
        serve(Cursor::new(input.as_bytes()), &mut out, tools, call).unwrap();
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn initialize_matches_protocol_version() {
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}"#,
            sample_tools(),
            |_, _| Ok(json!({})),
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(reply["result"]["protocolVersion"], "2024-11-05");
    }

    #[test]
    fn notification_initialized_is_ignored() {
        let out = exchange(
            "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
            sample_tools(),
            |_, _| Ok(json!({})),
        );
        assert!(out.is_empty());
    }

    #[test]
    fn ping_returns_empty_object() {
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#,
            sample_tools(),
            |_, _| Ok(json!({})),
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(reply["result"], json!({}));
    }

    #[test]
    fn tools_list_returns_descriptors() {
        let tools = sample_tools();
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#,
            tools.clone(),
            |_, _| Ok(json!({})),
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(reply["result"]["tools"], tools);
    }

    #[test]
    fn tools_call_text_and_json() {
        let json_line = exchange(
            r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"echo","arguments":{"x":"hi"}}}"#,
            sample_tools(),
            |_, args| Ok(json!({ "y": args["x"] })),
        );
        let reply: Value = serde_json::from_str(json_line.trim()).unwrap();
        assert_eq!(reply["result"]["content"][0]["type"], "text");
        assert_eq!(reply["result"]["content"][0]["text"], r#"{"y":"hi"}"#);

        let tools = json!([{
            "name": "say",
            "description": "say",
            "inputSchema": { "type": "object" }
        }]);
        let text_line = exchange(
            r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"say"}}"#,
            tools,
            |_, _| Ok(Value::String("plain".into())),
        );
        let reply: Value = serde_json::from_str(text_line.trim()).unwrap();
        assert_eq!(reply["result"]["content"][0]["text"], "plain");
    }

    #[test]
    fn tools_call_execution_error_sets_is_error() {
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"echo","arguments":{}}}"#,
            sample_tools(),
            |_, _| Err(anyhow!("boom")),
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(reply["result"]["isError"], true);
        assert!(reply["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("boom"));
    }

    #[test]
    fn unknown_method_and_bad_json() {
        let bad = exchange("not json\n", sample_tools(), |_, _| Ok(json!({})));
        let reply: Value = serde_json::from_str(bad.trim()).unwrap();
        assert_eq!(reply["error"]["code"], -32700);

        let unk = exchange(
            r#"{"jsonrpc":"2.0","id":7,"method":"nope"}"#,
            sample_tools(),
            |_, _| Ok(json!({})),
        );
        let reply: Value = serde_json::from_str(unk.trim()).unwrap();
        assert_eq!(reply["error"]["code"], -32601);
    }

    #[test]
    fn invalid_params_on_tools_call() {
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{}}"#,
            sample_tools(),
            |_, _| Ok(json!({})),
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(reply["error"]["code"], -32602);
    }

    #[test]
    fn overlong_line_discarded_without_reply() {
        let mut payload = vec![b'x'; MAX_LINE_BYTES + 1];
        payload.push(b'\n');
        payload.extend_from_slice(br#"{"jsonrpc":"2.0","id":9,"method":"ping"}"#);
        payload.push(b'\n');
        let mut out = Vec::new();
        serve(Cursor::new(payload), &mut out, sample_tools(), |_, _| {
            Ok(json!({}))
        })
        .unwrap();
        let text = String::from_utf8(out).unwrap();
        let lines: Vec<&str> = text.trim_end().split('\n').collect();
        assert_eq!(lines.len(), 1);
        let reply: Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(reply["id"], 9);
    }

    #[test]
    fn eof_exits_ok() {
        let mut out = Cursor::new(Vec::new());
        serve(Cursor::new(&b""[..]), &mut out, sample_tools(), |_, _| {
            Ok(json!({}))
        })
        .unwrap();
    }

    fn resource_call(name: &str, args: Value) -> Result<Value> {
        match name {
            "project_info" => Ok(json!({
                "files": ["src/logic.rs", "scene.json", "notes/a b.txt", "src/logic.rs"],
            })),
            "read_file" => {
                let path = args["path"].as_str().unwrap_or("");
                Ok(Value::String(format!("content:{path}")))
            }
            "scene_schema" => Ok(json!({
                "scene": { "properties": { "version": { "const": 1 } } }
            })),
            other => Err(anyhow!("unexpected call {other}")),
        }
    }

    #[test]
    fn resources_templates_list_empty() {
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":10,"method":"resources/templates/list"}"#,
            sample_tools(),
            resource_call,
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(reply["result"]["resourceTemplates"], json!([]));
    }

    #[test]
    fn resources_list_schema_and_encoded_files() {
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":11,"method":"resources/list"}"#,
            sample_tools(),
            resource_call,
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        let resources = reply["result"]["resources"].as_array().unwrap();
        assert_eq!(resources[0]["uri"], SCHEMA_URI);
        assert_eq!(resources[0]["mimeType"], "application/json");
        let uris: Vec<&str> = resources.iter().filter_map(|r| r["uri"].as_str()).collect();
        assert!(uris.contains(&"engine://project/src/logic.rs"));
        assert!(uris.contains(&"engine://project/scene.json"));
        assert!(uris.contains(&"engine://project/notes/a%20b.txt"));
        assert_eq!(
            uris.iter()
                .filter(|u| **u == "engine://project/src/logic.rs")
                .count(),
            1
        );
        let scene = resources
            .iter()
            .find(|r| r["name"] == "scene.json")
            .unwrap();
        assert_eq!(scene["mimeType"], "application/json");
    }

    #[test]
    fn resources_read_schema_and_file() {
        let schema_line = exchange(
            r#"{"jsonrpc":"2.0","id":12,"method":"resources/read","params":{"uri":"engine://schema/scene"}}"#,
            sample_tools(),
            resource_call,
        );
        let schema: Value = serde_json::from_str(schema_line.trim()).unwrap();
        let text = schema["result"]["contents"][0]["text"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(text).unwrap();
        assert_eq!(parsed["scene"]["properties"]["version"]["const"], 1);
        assert_eq!(
            schema["result"]["contents"][0]["mimeType"],
            "application/json"
        );

        let file_line = exchange(
            r#"{"jsonrpc":"2.0","id":13,"method":"resources/read","params":{"uri":"engine://project/src/logic.rs"}}"#,
            sample_tools(),
            resource_call,
        );
        let file: Value = serde_json::from_str(file_line.trim()).unwrap();
        assert_eq!(
            file["result"]["contents"][0]["text"],
            "content:src/logic.rs"
        );
        assert_eq!(file["result"]["contents"][0]["mimeType"], "text/plain");
    }

    #[test]
    fn resources_read_rejects_traversal_escaped_slash_and_nul() {
        for uri in [
            "engine://project/src/../secret.rs",
            "engine://project/src%2Flogic.rs",
            "engine://project/src%2flogic.rs",
            "engine://project/x%00y.rs",
            "engine://project/%2e%2e/secret.rs",
        ] {
            let req = format!(
                r#"{{"jsonrpc":"2.0","id":14,"method":"resources/read","params":{{"uri":"{uri}"}}}}"#
            );
            let line = exchange(&req, sample_tools(), resource_call);
            let reply: Value = serde_json::from_str(line.trim()).unwrap();
            assert_eq!(reply["error"]["code"], -32002, "uri={uri}");
        }
    }

    #[test]
    fn resources_read_unknown_uri_is_json_rpc_error() {
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":15,"method":"resources/read","params":{"uri":"engine://other"}}"#,
            sample_tools(),
            resource_call,
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(reply["error"]["code"], -32002);
    }

    #[test]
    fn percent_roundtrip_and_utf8() {
        let path = "notes/café file.rs";
        let uri = project_uri::from_path(path);
        assert_eq!(uri, "engine://project/notes/caf%C3%A9%20file.rs");
        let encoded = uri.strip_prefix(PROJECT_URI_PREFIX).unwrap();
        assert_eq!(project_uri::decode_path(encoded).unwrap(), path);
        assert_eq!(percent::decode("%C3%A9").unwrap(), "é");
        assert!(percent::decode("%zz").is_err());
        assert!(percent::decode("%a").is_err());
        assert!(percent::decode("%00").unwrap().contains('\0'));
    }

    #[test]
    fn resources_list_propagates_callback_error() {
        let line = exchange(
            r#"{"jsonrpc":"2.0","id":16,"method":"resources/list"}"#,
            sample_tools(),
            |_, _| Err(anyhow!("no project")),
        );
        let reply: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(reply["error"]["code"], -32002);
        assert!(reply["error"]["message"]
            .as_str()
            .unwrap()
            .contains("no project"));
    }
}
