// macOS proof with an isolated Relay runner and test-only storage.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
const [bin,exported,out]=process.argv.slice(2);
if(process.platform!=='darwin'||!out)throw Error('Pass native Relay binary, cooked directory and result JSON');
const scratch=await mkdtemp(join(tmpdir(),'sdk-native-ui-'));
let child,closed;
try{
  const layout=JSON.parse(await readFile(join(exported,'ui.json'),'utf8'));
  assert.ok(layout.panels.some(p=>p.items.some(i=>i.action==='save')));
  const helper=join(scratch,'event');
  execFileSync('xcrun',['clang','-fobjc-arc','-framework','Cocoa','-framework','CoreGraphics',fileURLToPath(new URL('native-input.m',import.meta.url)),'-o',helper]);
  child=spawn(resolve(bin),[resolve(exported)],{env:{...process.env,ENGINE_SAVE_DIR:scratch},stdio:['ignore','ignore','pipe']});
  let errors='';child.stderr.on('data',x=>{errors+=x;});
  closed=new Promise((ok,fail)=>{child.on('close',ok);child.on('error',fail);});
  const event=(...args)=>execFileSync(helper,[String(child.pid),...args.map(String)],{encoding:'utf8'}).trim();
  async function until(check){
    const end=Date.now()+10000;
    while(Date.now()<end){if(child.exitCode!==null)throw Error(errors);const result=await check();if(result)return result;await delay(90);}
    throw Error('No expected game response: '+event()+' '+errors);
  }
  const title=await until(()=>{const t=event();return t.includes('Западная пристань')&&t;});
  await delay(300);
  // Advance keyboard focus until the declared quick-save button activates.
  const slot=join(scratch,Buffer.from('relay-game').toString('hex'),'slot-quick.json');
  let saved,tabCount=0;
  for(;tabCount<10 && !saved;tabCount++){
    event(48);event(36);await delay(180);
    try{saved=JSON.parse(await readFile(slot,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  assert.equal(saved?.scene,'scene.json','authored Save button should respond to Tab and Return');
  const historical=JSON.parse(await readFile(new URL('fixtures/relay-v1.json',import.meta.url)));
  const stage=JSON.parse(await readFile(join(exported,historical.scene),'utf8'));
  let restored,loadTabs=0;
  // macOS may move or clear native focus when the host is backgrounded. Walk the
  // tab order rather than assuming a fixed focus owner or window stacking order.
  for(;loadTabs<20 && !restored;loadTabs++){
    await writeFile(slot,JSON.stringify(historical));
    event(48);event(36);await delay(180);
    const text=event();
    if(text.includes(stage.hud.title) && text.endsWith('1'))restored=text;
  }
  assert.ok(restored,'Load button did not restore the historical scene');
  const windowId=event('info');
  assert.ok(/^\d+$/.test(windowId));
  const capture=join(dirname(resolve(out)),'relay-native-ui.png');
  execFileSync('screencapture',['-x','-o','-l',windowId,join(scratch,'full.png')]);
  execFileSync('sips',['-Z','960',join(scratch,'full.png'),'--out',capture],{stdio:'ignore'});
  const result={platform:'macOS Metal',method:'Actual native window; Tab and Return targeted to the launched test PID. Read authored save slot, then restored the second scene using the authored Load button.',title,tabCount,loadTabs,savedScene:saved.scene,restoredTitle:restored,modelVersion:historical.version,capture:'relay-native-ui.png'};
  await writeFile(out,JSON.stringify(result,null,2)+'\n');console.log(result);
}finally{
  if(child && child.exitCode===null && child.signalCode===null)child.kill();
  if(closed)await closed;
  await rm(scratch,{recursive:true,force:true});
}
