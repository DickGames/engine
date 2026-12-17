// Use the Rust mauri binary for each launch, including its disposable cooked directory.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {nativeBinary} from '../tools/fixtures/mauri.mjs';

if(process.platform!=='darwin') throw Error('This integration test uses macOS WindowServer');
const report=process.argv[2];
const bin=nativeBinary();
const home=await realpath(await mkdtemp(join(tmpdir(),'sdk-native-identity-')));
const store=join(home,'slots');
const helper=join(home,'key');
const source=`use engine_core::{GameLogic,Input,World,Contact,SaveValue};
#[derive(Default)] pub struct Blank;
impl GameLogic for Blank {
    fn fixed_update(&mut self,w:&mut World,input:Input,_:&[Contact]){
        if input.interact {
            if w.hud.title.starts_with("Harbor") { w.emit("load_scene","scenes/cove.json") }
            else { w.hud.score += 7; }
        }
    }
    fn save_state(&self,w:&World)->Result<SaveValue,String> {Ok(w.hud.score.into())}
    fn load_state(&mut self,w:&mut World,payload:SaveValue)->Result<(),String> {
        w.hud.score=payload.as_i64().ok_or("Expected score")? as i32;
        Ok(())
    }
}`;
async function project(tag){
  const root=join(home,tag);
  execFileSync(bin,['new-rust',root],{stdio:['ignore','pipe','pipe']});
  await mkdir(join(root,'scenes'));
  await mkdir(join(root,'prefabs'));
  await writeFile(join(root,'prefabs/marker.json'),JSON.stringify({version:1,entities:[{id:'tile'}]}));
  await writeFile(join(root,'scene.json'),JSON.stringify({version:1,hud:{title:'Harbor '+tag},instances:[{id:'start',source:'prefabs/marker.json'}]}));
  await writeFile(join(root,'scenes/cove.json'),JSON.stringify({version:1,hud:{title:'Cove '+tag},instances:[{id:'cove',source:'../prefabs/marker.json'}]}));
  await writeFile(join(root,'src/logic.rs'),source);
  const {id}=JSON.parse(await readFile(join(root,'game.json')));
  return {root,id,slot:join(store,Buffer.from(id).toString('hex'),'slot-quick.json')};
}
async function until(fn, timeout=15000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const value=await fn();if(value)return value;await wait(120);}
  throw Error('Native QA timed out');
}
let active;
async function launch(proj){
  const p=spawn(bin,['native',proj.root],{
    env:{...process.env,ENGINE_SAVE_DIR:store},detached:true,stdio:['ignore','ignore','pipe']
  });
  const done=new Promise(resolve=>p.once('close',resolve));
  let errors='';
  p.stderr.on('data',chunk=>errors=(errors+chunk).slice(-16000));
  active={p,done};
  const processInfo=await until(()=>{
    if(p.exitCode!==null) throw Error('mauri exited: '+errors);
    const lines=execFileSync('ps',['-axo','pid=,command='],{encoding:'utf8'}).split('\n');
    const prefix='/sdk-native-player '+proj.root+'/.engine-cache/native/content-';
    const row=lines.find(line=>line.includes(prefix));
    if(!row)return;
    return {pid:Number(row.trim().split(/\s+/,1)[0]),stage:row.slice(row.indexOf(prefix)+prefix.length)};
  },180000);
  const pid=String(processInfo.pid);
  return {...processInfo,title:()=>execFileSync(helper,[pid],{encoding:'utf8'}).trim(),key:code=>execFileSync(helper,[pid,String(code)])};
}
async function close(){
  if(!active)return;
  const {p,done}=active;active=null;
  if(p.exitCode===null){try{process.kill(-p.pid,'SIGTERM');}catch{}}
  await done;
}
async function slot(file){
  try{return JSON.parse(await readFile(file));}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
try {
  execFileSync('xcrun',['clang','-fobjc-arc','-framework','Cocoa','-framework','CoreGraphics',
    fileURLToPath(new URL('./native-input.m',import.meta.url)),'-o',helper]);
  const a=await project('A'), b=await project('B');
  assert.notEqual(a.id,b.id);
  assert.equal(await readFile(join(a.root,'Cargo.toml'),'utf8'),await readFile(join(b.root,'Cargo.toml'),'utf8'));
  let game=await launch(a);
  const firstStage=game.stage;
  await until(()=>game.title().includes('Harbor A'));
  game.key(49);await until(()=>game.title().includes('Cove A'));
  game.key(49);await until(()=>game.title().endsWith('7'));
  game.key(96);
  const before=await until(()=>slot(a.slot));
  assert.equal(before.scene,'scenes/cove.json');assert.equal(before.state,7);assert.equal(before.game,a.id);
  await close();

  game=await launch(b);
  await until(()=>game.title().includes('Harbor B'));
  game.key(101); // Empty B slot must leave B at its own starting level.
  game.key(96);
  const other=await until(()=>slot(b.slot));
  assert.equal(other.game,b.id);assert.equal(other.state,0);assert.equal(other.scene,'scene.json');
  assert.deepEqual(await slot(a.slot),before);
  await close();

  game=await launch(a);
  assert.notEqual(game.stage,firstStage);
  await until(()=>game.title().includes('Harbor A'));
  game.key(101);
  const title=await until(()=>{const s=game.title();return s.includes('Cove A') && s.endsWith('7') && s;});
  const result={method:'macOS WindowServer + targeted keys; three mauri native launches; two freshly scaffolded external projects',
    cargoPackage:'blank-game',gamesWithDistinctIds:2,stageChangedOnRestart:true,restoredTitle:title,
    restoredScene:before.scene,restoredScore:before.state,secondGameScene:other.scene,secondGameScore:other.state,firstSlotUnchanged:true};
  if(report)await writeFile(report,JSON.stringify(result,null,2)+'\n');
  console.log(result);
}finally{await close();await rm(home,{recursive:true,force:true});}
