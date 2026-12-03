// macOS integration with the generated Relay binary. See docs/saves.md for invocation.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {spawn, execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
const [binary, content, report] = process.argv.slice(2);
if(process.platform!=='darwin' || !binary || !content || !report) throw Error('Pass macOS Relay runner, cooked scene directory, and output JSON path');
const scratch=await mkdtemp(join(tmpdir(),'engine-relay-checkpoint-'));
const helper=join(scratch,'event');
let child, exited, stderr='';
try {
  execFileSync('xcrun',['clang','-fobjc-arc','-framework','Cocoa','-framework','CoreGraphics',
    fileURLToPath(new URL('./native-input.m',import.meta.url)),'-o',helper]);
  child=spawn(resolve(binary),[resolve(content)],{env:{...process.env,ENGINE_SAVE_DIR:scratch},stdio:['ignore','ignore','pipe']});
  exited=new Promise((ok,fail)=>{child.once('error',fail);child.once('exit',ok);});
  child.stderr.on('data',chunk=>stderr+=chunk);
  const title=()=>execFileSync(helper,[String(child.pid)],{encoding:'utf8'}).trim();
  const key=code=>execFileSync(helper,[String(child.pid),String(code)]);
  async function until(check) {
    const until=Date.now()+12000;
    while(Date.now()<until) {
      if(child.exitCode!==null)throw Error('Runner closed: '+stderr);
      const value=await check(); if(value)return value;
      await wait(120);
    }
    throw Error('Timed out: '+title()+' '+stderr);
  }
  const first=await until(()=>{const s=title();return s.includes('Западная пристань')&&s;});
  const file=join(scratch,Buffer.from('relay-game').toString('hex'),'slot-quick.json');
  key(96); // F5
  const initial=await until(async()=>{try{return JSON.parse(await readFile(file));}catch{return false;}});
  assert.equal(initial.version,2);assert.equal(initial.scene,'scene.json');
  const old={...initial,version:1,scene:'scenes/inlet.json',state:{tile:[2,-1],lamps:['landing-3/signal/lamp']}};
  await writeFile(file,JSON.stringify(old));
  key(101); // F9
  const second=await until(()=>{const s=title();return s.includes('Соляная бухта') && s.endsWith('1') && s;});
  assert.deepEqual(JSON.parse(await readFile(file)),old);
  key(96);
  const migrated=await until(async()=>{ const s=JSON.parse(await readFile(file));return s.version===2&&s;});
  assert.equal(migrated.scene,'scenes/inlet.json');
  assert.deepEqual(migrated.state,{tile:[2,-1],lit:['landing-3/signal/lamp'],cooldown:0});
  const invalid={...migrated,state:{tile:[999,999],lit:[]}};
  await writeFile(file,JSON.stringify(invalid));key(101);
  await until(()=>stderr.includes('Checkpoint:'));
  assert.equal(title(),second);
  assert.deepEqual(JSON.parse(await readFile(file)),invalid);
  key(96);
  const recovered=await until(async()=>{const s=JSON.parse(await readFile(file));return s.state.tile[0]===2&&s;});
  assert.deepEqual(recovered.state,migrated.state);
  const result={platform:process.platform,method:'macOS window titles and CGEventPostToPid F5/F9 to the generated Relay host, isolated user storage',first,second,originalVersion:old.version,migratedVersion:migrated.version,restoredScene:migrated.scene,restoredState:recovered.state,corruptRejected:true};
  await writeFile(report,JSON.stringify(result,null,2)+'\n');console.log(result);
}finally{
  if(child && child.exitCode===null && child.signalCode===null)child.kill();
  if(exited)await exited;
  await rm(scratch,{recursive:true,force:true});
}
