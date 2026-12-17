//! Native static ESM graph walk and TypeScript transpilation for project entry modules.
//! Relative JSON dependencies (`import x from './data.json' with { type: 'json' }`)
//! are validated and copied byte-for-byte; JSON is never an entry.

use anyhow::{bail, Context, Result};
use oxc::allocator::Allocator;
use oxc::ast::ast::{Program, Statement, WithClause};
use oxc::codegen::{Codegen, CodegenOptions};
use oxc::parser::{Parser, ParserReturn};
use oxc::semantic::SemanticBuilder;
use oxc::span::{SourceType, Span};
use oxc::syntax::module_record::ModuleRecord;
use oxc::transformer::{HelperLoaderMode, TransformOptions, Transformer};
use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use crate::project::Project;

const MAX_MODULES: usize = 512;
const MAX_AGGREGATE_BYTES: usize = 32 * 1024 * 1024;
const MAX_DEPTH: usize = 64;
const FORBIDDEN_SEGMENTS: &[&str] = &[".engine-cache", "node_modules", "dist"];

/// Transpile and bundle the module graph reachable from `entry`.
///
/// Map keys are project-relative output paths: `.ts` sources become `{path}.ts.js`;
/// `.js`/`.mjs` keep their path; `.json` dependencies keep their path. Values are
/// executable ESM JavaScript with `.ts` import specifiers rewritten to `.ts.js`
/// for static hosts, or original JSON text for JSON modules. Import attributes
/// on JSON imports are retained.
pub fn compile(project: &Project, entry: &str) -> Result<BTreeMap<String, String>> {
    let entry = normalize_project_rel(entry)?;
    reject_forbidden_segments(&entry)?;
    if !is_allowed_source_ext(&entry) {
        bail!("unsupported entry extension: {entry}");
    }
    project.resolve(&entry).context("entry path")?;
    let bytes = project
        .read(&entry)
        .with_context(|| format!("read entry {entry}"))?;

    let mut walk = Walk {
        project,
        out: BTreeMap::new(),
        seen_sources: HashSet::new(),
        output_owners: HashMap::new(),
        budget: Budget::default(),
    };
    walk.compile_one(&entry, &bytes, 0)?;
    Ok(walk.out)
}

#[derive(Default)]
struct Budget {
    modules: usize,
    bytes: usize,
}

impl Budget {
    fn add_module(&mut self, nbytes: usize) -> Result<()> {
        self.modules += 1;
        if self.modules > MAX_MODULES {
            bail!("module graph exceeds limit ({MAX_MODULES})");
        }
        self.bytes = self
            .bytes
            .checked_add(nbytes)
            .ok_or_else(|| anyhow::anyhow!("module graph size overflow"))?;
        if self.bytes > MAX_AGGREGATE_BYTES {
            bail!("module graph exceeds aggregate byte limit ({MAX_AGGREGATE_BYTES})");
        }
        Ok(())
    }
}

struct Walk<'a> {
    project: &'a Project,
    out: BTreeMap<String, String>,
    seen_sources: HashSet<String>,
    output_owners: HashMap<String, String>,
    budget: Budget,
}

impl Walk<'_> {
    fn compile_one(&mut self, rel: &str, bytes: &[u8], depth: usize) -> Result<()> {
        if depth > MAX_DEPTH {
            bail!("module graph exceeds depth limit ({MAX_DEPTH})");
        }
        // Cycles and diamonds are keyed by source path, not output path.
        if !self.seen_sources.insert(rel.to_string()) {
            return Ok(());
        }

        let key = output_key(rel);
        if let Some(owner) = self.output_owners.get(&key) {
            bail!("module output collision: {rel} and {owner} both produce {key}");
        }
        self.output_owners.insert(key.clone(), rel.to_string());
        self.budget.add_module(bytes.len())?;

        if is_json_module(rel) {
            let json = copy_json_module(rel, bytes)?;
            self.out.insert(key, json);
            return Ok(());
        }

        let source = std::str::from_utf8(bytes).with_context(|| format!("utf-8 in {rel}"))?;
        let kind = source_kind(rel)?;
        let (js, deps) = process_source(rel, source, kind)?;
        self.out.insert(key, js);

        for dep in deps {
            if self.seen_sources.contains(&dep) {
                continue;
            }
            let dep_bytes = self
                .project
                .read(&dep)
                .with_context(|| format!("read {dep}"))?;
            self.compile_one(&dep, &dep_bytes, depth + 1)?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum SourceKind {
    TypeScript,
    JavaScript,
}

fn source_kind(rel: &str) -> Result<SourceKind> {
    if rel.ends_with(".ts") {
        Ok(SourceKind::TypeScript)
    } else if rel.ends_with(".mjs") || rel.ends_with(".js") {
        Ok(SourceKind::JavaScript)
    } else {
        bail!("unsupported module extension: {rel}");
    }
}

fn process_source(rel: &str, source: &str, kind: SourceKind) -> Result<(String, Vec<String>)> {
    let allocator = Allocator::default();
    match kind {
        SourceKind::TypeScript => {
            let transformed = transpile_typescript(&allocator, rel, source)?;
            let parsed = parse_js_module(&allocator, rel, &transformed)?;
            reject_dynamic_imports(&parsed.module_record, rel)?;
            require_json_import_attributes(&parsed.program, rel)?;
            let deps = module_deps(&parsed.module_record, rel)?;
            let js = rewrite_ts_import_extensions(&transformed, &parsed.module_record);
            Ok((js, deps))
        }
        SourceKind::JavaScript => {
            let parsed = parse_js_module(&allocator, rel, source)?;
            reject_dynamic_imports(&parsed.module_record, rel)?;
            require_json_import_attributes(&parsed.program, rel)?;
            let deps = module_deps(&parsed.module_record, rel)?;
            let js = rewrite_ts_import_extensions(source, &parsed.module_record);
            Ok((js, deps))
        }
    }
}

struct ParsedJs<'a> {
    module_record: ModuleRecord<'a>,
    program: Program<'a>,
}

fn parse_js_module<'a>(
    allocator: &'a Allocator,
    rel: &str,
    source: &'a str,
) -> Result<ParsedJs<'a>> {
    let source_type = SourceType::mjs();
    let ParserReturn {
        program,
        module_record,
        diagnostics,
        fatal_error,
        ..
    } = Parser::new(allocator, source, source_type).parse();
    if fatal_error || !diagnostics.is_empty() {
        bail!(
            "parse error in {rel}: {}",
            diagnostics
                .iter()
                .map(|d| d.to_string())
                .collect::<Vec<_>>()
                .join("; ")
        );
    }
    let semantic = SemanticBuilder::new()
        .with_check_syntax_error(true)
        .build(&program);
    if !semantic.diagnostics.is_empty() {
        bail!(
            "semantic error in {rel}: {}",
            semantic
                .diagnostics
                .iter()
                .map(|d| d.to_string())
                .collect::<Vec<_>>()
                .join("; ")
        );
    }
    Ok(ParsedJs {
        module_record,
        program,
    })
}

fn copy_json_module(rel: &str, bytes: &[u8]) -> Result<String> {
    let text = std::str::from_utf8(bytes).with_context(|| format!("utf-8 in {rel}"))?;
    serde_json::from_str::<serde_json::Value>(text)
        .with_context(|| format!("invalid JSON in {rel}"))?;
    Ok(text.to_string())
}

fn is_json_module(rel: &str) -> bool {
    rel.ends_with(".json")
}

fn require_json_import_attributes(program: &Program<'_>, from_rel: &str) -> Result<()> {
    for stmt in &program.body {
        match stmt {
            Statement::ImportDeclaration(decl) => {
                if decl.import_kind.is_type() {
                    continue;
                }
                ensure_json_type_attribute(
                    from_rel,
                    decl.source.value.as_str(),
                    decl.with_clause.as_deref(),
                )?;
            }
            Statement::ExportFromDeclaration(decl) => {
                if decl.export_kind.is_type() {
                    continue;
                }
                ensure_json_type_attribute(
                    from_rel,
                    decl.source.value.as_str(),
                    decl.with_clause.as_deref(),
                )?;
            }
            Statement::ExportAllDeclaration(decl) => {
                if decl.export_kind.is_type() {
                    continue;
                }
                ensure_json_type_attribute(
                    from_rel,
                    decl.source.value.as_str(),
                    decl.with_clause.as_deref(),
                )?;
            }
            _ => {}
        }
    }
    Ok(())
}

fn ensure_json_type_attribute(
    from_rel: &str,
    spec: Option<&str>,
    with_clause: Option<&WithClause<'_>>,
) -> Result<()> {
    let Some(spec) = spec else {
        return Ok(());
    };
    if !spec.ends_with(".json") {
        return Ok(());
    }
    if has_type_json_attribute(with_clause) {
        return Ok(());
    }
    bail!("JSON import requires with {{ type: 'json' }} in {from_rel}: {spec}");
}

fn has_type_json_attribute(with_clause: Option<&WithClause<'_>>) -> bool {
    let Some(clause) = with_clause else {
        return false;
    };
    clause
        .with_entries
        .iter()
        .any(|attr| attr.key.as_js_str() == "type" && attr.value.value == "json")
}

fn transpile_typescript(allocator: &Allocator, rel: &str, source: &str) -> Result<String> {
    let source_type = SourceType::ts().with_module(true);
    let ParserReturn {
        mut program,
        diagnostics,
        fatal_error,
        ..
    } = Parser::new(allocator, source, source_type).parse();
    if fatal_error || !diagnostics.is_empty() {
        bail!(
            "TypeScript parse error in {rel}: {}",
            diagnostics
                .iter()
                .map(|d| d.to_string())
                .collect::<Vec<_>>()
                .join("; ")
        );
    }

    let ret = SemanticBuilder::new()
        .with_excess_capacity(2.0)
        .with_check_syntax_error(true)
        .build(&program);
    if !ret.diagnostics.is_empty() {
        bail!(
            "TypeScript semantic error in {rel}: {}",
            ret.diagnostics
                .iter()
                .map(|d| d.to_string())
                .collect::<Vec<_>>()
                .join("; ")
        );
    }
    let scoping = ret.semantic.into_scoping();

    let path = Path::new(rel);
    let mut options = TransformOptions::default();
    options.helper_loader.mode = HelperLoaderMode::External;
    let ret = Transformer::new(allocator, path, &options).build_with_scoping(scoping, &mut program);
    if !ret.diagnostics.is_empty() {
        bail!(
            "TypeScript transform error in {rel}: {}",
            ret.diagnostics
                .iter()
                .map(|d| d.to_string())
                .collect::<Vec<_>>()
                .join("; ")
        );
    }

    let code = Codegen::new()
        .with_options(CodegenOptions::default())
        .build(&program)
        .code;
    Ok(code)
}

fn reject_dynamic_imports(module_record: &ModuleRecord<'_>, rel: &str) -> Result<()> {
    if module_record.dynamic_imports.is_empty() {
        return Ok(());
    }
    bail!("dynamic import is not allowed in {rel}");
}

fn module_deps(module_record: &ModuleRecord<'_>, from_rel: &str) -> Result<Vec<String>> {
    let base = parent_rel_dir(from_rel);
    let mut deps = Vec::new();
    let mut uniq = HashSet::new();

    for (spec_str, requests) in &module_record.requested_modules {
        let spec = spec_str.as_str();
        if requests.iter().all(|r| r.is_type) {
            continue;
        }
        validate_specifier(spec).with_context(|| format!("in {from_rel}"))?;
        let resolved = resolve_specifier_path(&base, spec)
            .with_context(|| format!("resolve {spec:?} from {from_rel}"))?;
        reject_forbidden_segments(&resolved)?;
        if uniq.insert(resolved.clone()) {
            deps.push(resolved);
        }
    }
    deps.sort();
    Ok(deps)
}

fn validate_specifier(spec: &str) -> Result<()> {
    if spec.is_empty() {
        bail!("empty import specifier");
    }
    if spec.contains('\0') {
        bail!("import specifier must not contain NUL");
    }
    if spec.starts_with('/') {
        bail!("absolute import path is not allowed");
    }
    if !spec.starts_with("./") && !spec.starts_with("../") {
        if spec.contains(':') || looks_like_bare(spec) {
            bail!("bare or protocol import is not allowed: {spec}");
        }
        bail!("only relative imports are allowed: {spec}");
    }
    if spec.contains(':') {
        bail!("protocol import is not allowed: {spec}");
    }
    if spec.contains('\\') {
        bail!("import specifier must not contain backslashes");
    }
    validate_import_segments(spec)
}

fn looks_like_bare(spec: &str) -> bool {
    !spec.starts_with('.') && !spec.starts_with('/')
}

fn validate_import_segments(rel: &str) -> Result<()> {
    for segment in rel.split('/') {
        if segment.is_empty() {
            bail!("empty path segment in import");
        }
        if segment == "." {
            continue;
        }
        if segment == ".." {
            continue;
        }
        if !safe_ascii_segment(segment) {
            bail!("unsafe path segment in import: {segment}");
        }
        if let Some(ext) = segment.rsplit_once('.').map(|(_, e)| e) {
            if !matches!(ext, "js" | "ts" | "mjs" | "json") {
                bail!("disallowed extension in import path: .{ext}");
            }
        }
    }
    Ok(())
}

fn safe_ascii_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn parent_rel_dir(rel: &str) -> String {
    Path::new(rel)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
}

fn resolve_specifier_path(base_dir: &str, spec: &str) -> Result<String> {
    let joined = if base_dir.is_empty() {
        spec.to_string()
    } else {
        format!("{base_dir}/{spec}")
    };
    let normalized = lexical_normalize(&joined)?;
    if normalized == "." || normalized.is_empty() {
        bail!("import resolves outside project");
    }
    if is_json_module(&normalized) {
        return Ok(normalized);
    }
    if has_allowed_source_ext(&normalized) {
        return Ok(normalized);
    }
    for ext in [".ts", ".mjs", ".js"] {
        let candidate = format!("{normalized}{ext}");
        if has_allowed_source_ext(&candidate) {
            return Ok(candidate);
        }
    }
    bail!("cannot resolve import to a module file: {spec}");
}

fn lexical_normalize(rel: &str) -> Result<String> {
    let mut stack: Vec<String> = Vec::new();
    for segment in rel.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            if stack.pop().is_none() {
                bail!("path escapes project root");
            }
            continue;
        }
        if !safe_ascii_segment(segment) {
            bail!("unsafe path segment: {segment}");
        }
        stack.push(segment.to_string());
    }
    Ok(stack.join("/"))
}

fn normalize_project_rel(rel: &str) -> Result<String> {
    if rel.is_empty() {
        bail!("expected a project-relative path");
    }
    if rel.contains('\0') || rel.contains(':') || rel.contains('\\') {
        bail!("invalid project-relative path");
    }
    if rel.starts_with('/') || Path::new(rel).is_absolute() {
        bail!("absolute paths are not allowed");
    }
    validate_rel_segments(rel)?;
    lexical_normalize(rel)
}

fn validate_rel_segments(rel: &str) -> Result<()> {
    for segment in rel.split('/') {
        if segment.is_empty() {
            bail!("empty path segment");
        }
        if segment == ".." {
            bail!("path traversal is not allowed");
        }
        if segment == "." {
            continue;
        }
        if !safe_ascii_segment(segment) {
            bail!("unsafe path segment: {segment}");
        }
    }
    Ok(())
}

fn reject_forbidden_segments(rel: &str) -> Result<()> {
    for segment in rel.split('/') {
        if FORBIDDEN_SEGMENTS.contains(&segment) {
            bail!("path segment {segment} is not allowed");
        }
    }
    Ok(())
}

fn has_allowed_source_ext(path: &str) -> bool {
    path.ends_with(".ts") || path.ends_with(".mjs") || path.ends_with(".js")
}

fn is_allowed_source_ext(path: &str) -> bool {
    has_allowed_source_ext(path)
}

fn output_key(source_rel: &str) -> String {
    if source_rel.ends_with(".ts") {
        format!("{source_rel}.js")
    } else {
        source_rel.to_string()
    }
}

fn rewrite_ts_import_extensions(code: &str, module_record: &ModuleRecord<'_>) -> String {
    let mut edits: Vec<(u32, u32, String)> = Vec::new();
    for (spec_str, requests) in &module_record.requested_modules {
        let spec = spec_str.as_str();
        let Some(new_inner) = ts_spec_to_static(spec) else {
            continue;
        };
        for req in requests {
            if req.is_type {
                continue;
            }
            let span = req.span;
            let Some((quote, _)) = quote_wrapping(code, span) else {
                continue;
            };
            let replacement = format!("{quote}{new_inner}{quote}");
            edits.push((span.start, span.end, replacement));
        }
    }
    if edits.is_empty() {
        return code.to_string();
    }
    edits.sort_by_key(|edit| Reverse(edit.0));
    let mut out = code.to_string();
    for (start, end, text) in edits {
        let s = start as usize;
        let e = end as usize;
        if s <= out.len() && e <= out.len() && s <= e {
            out.replace_range(s..e, &text);
        }
    }
    out
}

fn ts_spec_to_static(spec: &str) -> Option<String> {
    if spec.ends_with(".ts") && !spec.ends_with(".ts.js") {
        Some(format!("{spec}.js"))
    } else {
        None
    }
}

fn quote_wrapping(code: &str, span: Span) -> Option<(char, &str)> {
    let start = span.start as usize;
    let end = span.end as usize;
    let slice = code.get(start..end)?;
    let quote = slice.chars().next()?;
    if (quote == '"' || quote == '\'') && slice.ends_with(quote) {
        Some((quote, &slice[1..slice.len() - 1]))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open project");
        (dir, project)
    }

    fn write(project: &Project, rel: &str, body: &str) {
        project.write(rel, body.as_bytes()).unwrap();
    }

    #[test]
    fn transpiles_typescript_and_rewrites_ts_imports() {
        let (_dir, project) = temp_project();
        write(
            &project,
            "lib/util.ts",
            "export const n: number = 1;\nexport type T = string;\n",
        );
        write(
            &project,
            "main.ts",
            "import { n } from './lib/util.ts';\nimport type { T } from './lib/util.ts';\nconsole.log(n);\n",
        );

        let out = compile(&project, "main.ts").unwrap();
        assert!(out.contains_key("main.ts.js"));
        assert!(out.contains_key("lib/util.ts.js"));
        let main = out.get("main.ts.js").unwrap();
        assert!(!main.contains(": number"));
        assert!(main.contains("console.log"));
        assert!(main.contains("./lib/util.ts.js"));
        let util = out.get("lib/util.ts.js").unwrap();
        assert!(!util.contains("export type"));
    }

    #[test]
    fn handles_import_cycles() {
        let (_dir, project) = temp_project();
        write(
            &project,
            "a.mjs",
            "import './b.mjs';\nexport const a = 1;\n",
        );
        write(
            &project,
            "b.mjs",
            "import './a.mjs';\nexport const b = 2;\n",
        );
        let out = compile(&project, "a.mjs").unwrap();
        assert_eq!(out.len(), 2);
        assert!(out.contains_key("a.mjs"));
        assert!(out.contains_key("b.mjs"));
    }

    #[test]
    fn rejects_escape_and_forbidden_segments() {
        let (_dir, project) = temp_project();
        write(&project, "pkg/hidden.js", "export const x = 1;\n");
        write(&project, "evil.mjs", "import '../../etc/passwd';\n");
        assert!(compile(&project, "evil.mjs").is_err());

        write(&project, "nm.mjs", "import './node_modules/x.js';\n");
        write(&project, "node_modules/x.js", "export const x = 1;\n");
        assert!(compile(&project, "nm.mjs").is_err());

        write(&project, "cache.mjs", "import './.engine-cache/x.js';\n");
        write(&project, ".engine-cache/x.js", "export const x = 1;\n");
        assert!(compile(&project, "cache.mjs").is_err());

        write(&project, "dist.mjs", "import './dist/x.js';\n");
        write(&project, "dist/x.js", "export const x = 1;\n");
        assert!(compile(&project, "dist.mjs").is_err());

        write(&project, "into.mjs", "import './pkg/hidden.js';\n");
        assert!(compile(&project, "into.mjs").is_ok());
    }

    #[test]
    fn rejects_externals_and_dynamic_import() {
        let (_dir, project) = temp_project();
        write(&project, "bare.mjs", "import 'lodash';\n");
        assert!(compile(&project, "bare.mjs").is_err());

        write(&project, "node.mjs", "import 'node:fs';\n");
        assert!(compile(&project, "node.mjs").is_err());

        write(&project, "dyn.mjs", "const m = import('./other.mjs');\n");
        write(&project, "other.mjs", "export const o = 1;\n");
        assert!(compile(&project, "dyn.mjs").is_err());
    }

    #[test]
    fn entry_ts_key_is_entry_plus_js() {
        let (_dir, project) = temp_project();
        write(&project, "src/app.ts", "export const v = 0;\n");
        let out = compile(&project, "src/app.ts").unwrap();
        assert_eq!(out.keys().next().unwrap().as_str(), "src/app.ts.js");
    }

    #[test]
    fn normalize_rejects_traversal_in_entry() {
        let (_dir, project) = temp_project();
        write(&project, "ok.mjs", "export const x = 1;\n");
        assert!(compile(&project, "../ok.mjs").is_err());
        assert!(compile(&project, "a//b.mjs").is_err());
    }

    #[test]
    fn rejects_ts_output_collision_with_literal_js() {
        let (_dir, project) = temp_project();
        write(&project, "a.ts", "export const fromTs = 1;\n");
        write(&project, "a.ts.js", "export const fromJs = 2;\n");
        write(
            &project,
            "main.mjs",
            "import './a.ts';\nimport './a.ts.js';\n",
        );
        let err = compile(&project, "main.mjs").unwrap_err();
        let msg = format!("{err:#}");
        assert!(
            msg.contains("collision") && msg.contains("a.ts.js"),
            "expected collision error, got: {msg}"
        );
    }

    #[test]
    fn rejects_collision_when_literal_js_comes_first() {
        let (_dir, project) = temp_project();
        write(&project, "a.ts", "export const fromTs = 1;\n");
        write(&project, "a.ts.js", "export const fromJs = 2;\n");
        write(
            &project,
            "main.mjs",
            "import './a.ts.js';\nimport './a.ts';\n",
        );
        assert!(compile(&project, "main.mjs").is_err());
    }

    #[test]
    fn typescript_import_cycle_tracked_by_source_path() {
        let (_dir, project) = temp_project();
        write(
            &project,
            "a.ts",
            "import './b.ts';\nexport const a: number = 1;\n",
        );
        write(
            &project,
            "b.ts",
            "import './a.ts';\nexport const b: number = 2;\n",
        );
        let out = compile(&project, "a.ts").unwrap();
        assert_eq!(out.len(), 2);
        assert!(out.contains_key("a.ts.js"));
        assert!(out.contains_key("b.ts.js"));
    }

    #[test]
    fn diamond_dependency_compiles_shared_module_once() {
        let (_dir, project) = temp_project();
        write(&project, "c.mjs", "export const c = 3;\n");
        write(
            &project,
            "a.mjs",
            "import './c.mjs';\nexport const a = 1;\n",
        );
        write(
            &project,
            "b.mjs",
            "import './c.mjs';\nexport const b = 2;\n",
        );
        write(
            &project,
            "main.mjs",
            "import './a.mjs';\nimport './b.mjs';\n",
        );
        let out = compile(&project, "main.mjs").unwrap();
        assert_eq!(out.len(), 4);
        assert!(out.contains_key("c.mjs"));
    }

    #[test]
    fn rejects_graph_deeper_than_max_depth() {
        let (_dir, project) = temp_project();
        write(&project, "leaf.mjs", "export const n = 0;\n");
        let mut prev = "leaf.mjs".to_string();
        for i in 0..=MAX_DEPTH {
            let name = format!("d{i}.mjs");
            write(&project, &name, &format!("import './{prev}';\n"));
            prev = name;
        }
        let err = compile(&project, &prev).unwrap_err();
        let msg = format!("{err:#}");
        assert!(
            msg.contains("depth"),
            "expected depth limit error, got: {msg}"
        );
    }

    #[test]
    fn compiles_json_import_like_breakwater() {
        let (_dir, project) = temp_project();
        let json_body = "{\n  \"width\": 8,\n  \"height\": 8,\n  \"tileWidth\": 32\n}\n";
        write(&project, "islands.tilemap.json", json_body);
        write(
            &project,
            "main.mjs",
            "import level from './islands.tilemap.json' with {type:'json'}\nexport default level\n",
        );

        let out = compile(&project, "main.mjs").unwrap();
        assert_eq!(out.get("islands.tilemap.json").unwrap(), json_body);
        let main = out.get("main.mjs").unwrap();
        assert!(main.contains("./islands.tilemap.json"));
        assert!(main.contains("with {type:'json'}"));
        assert!(main.contains("import level from"));
    }

    #[test]
    fn compiles_typescript_json_import_retaining_attributes() {
        let (_dir, project) = temp_project();
        let json_body = "{\"n\":1}\n";
        write(&project, "data.json", json_body);
        write(
            &project,
            "main.ts",
            "import level from './data.json' with { type: 'json' };\nexport const v: number = level.n;\n",
        );

        let out = compile(&project, "main.ts").unwrap();
        assert_eq!(out.get("data.json").unwrap(), json_body);
        let main = out.get("main.ts.js").unwrap();
        assert!(main.contains("./data.json"));
        assert!(main.contains("with"));
        assert!(main.contains("json"));
        assert!(!main.contains(": number"));
    }

    #[test]
    fn rejects_invalid_json_dependency() {
        let (_dir, project) = temp_project();
        project.write("bad.json", b"{not-json").unwrap();
        write(
            &project,
            "main.mjs",
            "import level from './bad.json' with {type:'json'}\n",
        );
        let err = compile(&project, "main.mjs").unwrap_err();
        let msg = format!("{err:#}");
        assert!(
            msg.contains("invalid JSON") || msg.to_lowercase().contains("json"),
            "expected invalid JSON error, got: {msg}"
        );
    }

    #[test]
    fn rejects_json_path_traversal() {
        let (_dir, project) = temp_project();
        write(
            &project,
            "main.mjs",
            "import level from '../secret.json' with {type:'json'}\n",
        );
        assert!(compile(&project, "main.mjs").is_err());
    }

    #[test]
    fn rejects_json_entry_and_missing_type_attribute() {
        let (_dir, project) = temp_project();
        write(&project, "data.json", "{\"ok\":true}\n");
        assert!(compile(&project, "data.json").is_err());

        write(
            &project,
            "bare.mjs",
            "import level from './data.json'\nexport default level\n",
        );
        let err = compile(&project, "bare.mjs").unwrap_err();
        let msg = format!("{err:#}");
        assert!(
            msg.contains("type") && msg.contains("json"),
            "expected missing type attribute error, got: {msg}"
        );
    }
}
