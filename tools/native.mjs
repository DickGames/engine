// Build a desktop host for the project's own Rust game type. Keep generated
// sources alongside other local build artifacts so source projects stay portable.
import {readFile, realpath, mkdtemp, rm, copyFile, constants} from 'node:fs/promises';
import {join, relative, delimiter, resolve} from 'node:path';
import {sourceRevision} from './revisions.mjs';
import {nativeGameId} from './game-id.mjs';
import {exportNativeUI} from './export-ui.mjs';
import {refreshAssets} from "./assets.mjs";
import {sdk, prepareSceneContent} from './project.mjs';
import {atomicWrite, exists, projectPath, run} from './files.mjs';

export async function runNative(directory, capture, visit) {
  const root = await realpath(directory);
  const env = {...process.env};
  if(env.HOME) env.PATH = [join(env.HOME,'.cargo','bin'),env.PATH].join(delimiter);
  const cargo = env.CARGO || 'cargo';
  const gameId = await nativeGameId(root);
  const manifest = await projectPath(root, 'Cargo.toml');
  const meta = JSON.parse(await run(cargo, ['+stable','metadata','--manifest-path',manifest,'--format-version','1','--no-deps'], {cwd:root,env,quiet:true}));
  const pkg = meta.packages.find(p => p.manifest_path === manifest);
  if(!pkg?.targets.some(t => t.crate_types.includes('rlib'))) throw Error('A native game needs an rlib target');
  const cache = await projectPath(root,'.engine-cache/native');
  const dependencyPath = p => JSON.stringify(relative(cache,p).replaceAll('\\','/'));
  const contents = `[package]
name = "sdk-native-player"
version = "0.1.0"
edition = "2021"
publish = false

[workspace]

[dependencies]
serde_json = "1"
rules = { package = ${JSON.stringify(pkg.name)}, path = ${dependencyPath(root)} }
engine-core = { path = ${dependencyPath(join(sdk,'crates/core'))}, default-features = false }
game_viewer = { package = "engine-viewer", path = ${dependencyPath(join(sdk,'crates/viewer'))}, default-features = false }

[profile.dev]
debug = 0
incremental = false
`;
  const entry = `mod route;
use std::{fs, path::{Path,PathBuf}};
fn main() -> Result<(), String> {
    let root = PathBuf::from(std::env::args_os().nth(1).ok_or("Expected cooked content directory")?);
    let source = fs::read_to_string(root.join("scene.json")).map_err(|e| e.to_string())?;
    let mut game = engine_core::Runtime::<rules::ProjectRules>::from_json(&source)?;
    if let Some(path) = std::env::args_os().nth(2) {
        if path == "--route" { return route::serve(game, &root); }
        game.step_fixed(engine_core::Input::default());
        println!("{}", game_viewer::native::capture(&game.frame_json(), &root, Path::new(&path), 960, 540, 0.)?);
        return Ok(());
    }
    game_viewer::native::run_window_at(game, &root, Path::new("scene.json"), ${JSON.stringify(gameId)})
}
`;
  async function update(path, text) {
    if(await exists(path) && await readFile(path,'utf8') === text) return;
    await atomicWrite(path,text);
  }
  await update(join(cache,'Cargo.toml'),contents);
  await update(join(cache,'src/main.rs'),entry);
  await update(join(cache,'src/route.rs'),await readFile(join(sdk,'tools/native-route.rs'),'utf8'));
  if(!await exists(join(cache,'Cargo.lock'))) await atomicWrite(join(cache,'Cargo.lock'),await readFile(join(sdk,'Cargo.lock')));
  await refreshAssets(root);
  const source=visit?await sourceRevision(root):undefined;
  const content = await mkdtemp(join(cache,'content-'));
  try {
    await prepareSceneContent(root,content);
    await exportNativeUI(root,content);
    if(visit)return await visit({source,cargo,manifest:join(cache,'Cargo.toml'),root,env,content});
    const png=join(content,'native-preview.png');
    const output=await run(cargo,['+stable','run','--manifest-path',join(cache,'Cargo.toml'),'--',content,...(capture?[png]:[])],{cwd:root,env});
    if(capture){
      await copyFile(png,resolve(capture),constants.COPYFILE_EXCL);
      return {path:resolve(capture),width:960,height:540,tick:1,backend:output.trim().split("\n").at(-1)};
    }
  } finally { await rm(content,{recursive:true,force:true}); }
}
