// Build a standalone project, exercise real DOM controls and inspect the resulting Rust frame.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {preview} from './preview.mjs';
import {newProject,buildProject,serve} from './project.mjs';
import {validateUILayout} from '../web/ui-layout.mjs';

const layout={
  version:1,theme:{accent:'#ef9042',panel:'#253878'}, defaults:{menu:false,result:false},
  panels:[
    {id:'mission',anchor:'top-left',items:[
      {id:'heading',type:'text',text:'{hud.title}',variant:'title'},
      {id:'scanned',type:'text',text:'Scans {hud.values.scans}'},
      {id:'energy',type:'meter',label:'Sensor scans',value:'hud.values.scans',max:3},
      {id:'kit',type:'list',label:'Inventory',value:'hud.values.kit',text:'{item.name} × {item.count}'},
      {id:'done',type:'text',text:'Charge full',when:{path:'hud.values.scans',equals:3}},
    ]},
    {id:'inventory',anchor:'top-right',layout:'row',items:[
      {id:'scan',type:'button',action:'command:scan',label:'Scan'},
      {id:'load',type:'button',action:'load',label:'Load empty slot',slot:'empty'},
    ]},
    {id:'console',anchor:'bottom-center',items:[
      {id:'go',type:'button',action:'interact',label:'Activate'},
    ]},
  ],
};
for(const update of [
  spec=>{spec.version=7;},
  spec=>{spec.panels[1].id='mission';},
  spec=>{spec.panels[1].items[0].action='command:<invalid>';},
  spec=>{spec.panels[0].items[0].text='{entities.0.position}';},
  spec=>{spec.panels[1].items[1].slot='bad/slot';},
  spec=>{spec.theme.accent='url(invalid)';},
]){
  const broken=structuredClone(layout);
  update(broken);
  assert.throws(()=>validateUILayout(broken),/ui.json/);
}
const root=await mkdtemp(join(tmpdir(),'sdk-ui-'));
let browser,server;
try{
  await newProject(root);
  const scene=JSON.parse(await readFile(join(root,'scene.json'),'utf8'));
  scene.hud={title:'<b>Mission</b>',values:{scans:0,kit:[{name:'Lens',count:2},{name:'Map',count:1}] }};
  await writeFile(join(root,'scene.json'),JSON.stringify(scene));
  await writeFile(join(root,'ui.json'),JSON.stringify(layout));
  await writeFile(join(root,'src/logic.rs'),`
use engine_core::{Contact, GameLogic, Input, World};
#[derive(Default)]
pub struct Blank;
impl GameLogic for Blank {
    fn fixed_update(&mut self, world: &mut World, input: Input, _: &[Contact]) {
        let scans = world.ui_actions().iter().filter(|cmd| cmd.as_str()=="scan").count();
        world.hud.score += scans as i32;
        if input.interact {world.hud.lives += 1;}
        world.hud.values.insert("scans".into(), world.hud.score.into());
    }
}
`);
  await buildProject(root);
  const site=join(root,'dist');
  assert.deepEqual(JSON.parse(await readFile(join(site,'ui.json'),'utf8')),layout);
  server=await serve(site);
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',ignoreDefaultArgs:['--enable-unsafe-swiftshader']});
  const report=[];
  for(const [backend,width] of [['webgpu',960],['webgl2',375]]){
    const page=await browser.newPage({viewport:{width,height:650},hasTouch:true});
    const errors=[];page.on('pageerror',e=>errors.push(String(e)));
    await page.goto(server.url+'?paused&renderer='+backend);
    await page.waitForFunction(()=>window.engine || window.engineError);
    assert.equal(await page.evaluate(()=>window.engineError),undefined);
    const actual=await page.evaluate(()=>window.engine.backend());
    assert.equal(actual,backend==='webgpu'?'BrowserWebGpu':'Gl');
    assert.equal(await page.getByRole('heading',{name:'<b>Mission</b>'}).isVisible(),true);
    assert.equal(await page.locator('.bar').isVisible(),false);
    await page.locator('#scan').focus();await page.keyboard.press('Space');
    // Keyboard activation queues exactly once. Sub-tick updates preserve pending commands.
    await page.evaluate(()=>{window.engine.step(.001);window.engine.step(.034);});
    assert.equal(await page.locator('#scanned').innerText(),'Scans 1');
    assert.equal(await page.locator('#done').isVisible(),false);
    assert.deepEqual(await page.getByRole('list',{name:'Inventory'}).getByRole('listitem').allTextContents(),['Lens × 2','Map × 1']);
    await page.locator('#scan').tap();await page.locator('#scan').tap();
    await page.evaluate(()=>window.engine.step(1/60));
    assert.equal(await page.locator('#energy progress').getAttribute('value'),'3');
    assert.equal(await page.locator('#done').isVisible(),true);
    assert.equal(await page.evaluate(()=>window.engine.state().hud.lives),0);
    const [left,right]=await Promise.all(['#mission','#inventory'].map(s=>page.locator(s).boundingBox()));
    assert.ok(left.x+left.width<=right.x+1 || left.y+left.height<=right.y+1 || right.x+right.width<=left.x+1);
    const color=await page.locator('#mission').evaluate(n=>getComputedStyle(n).backgroundColor);
    assert.equal(color,'rgb(37, 56, 120)');
    await page.locator('#load').tap();
    const message=page.getByRole('status').filter({hasText:'No save in slot'});
    await message.waitFor();
    const hit=await page.locator('#go').evaluate(el=>{
      const box=el.getBoundingClientRect();
      return el.getRootNode().elementFromPoint(box.x+box.width/2,box.y+box.height/2)===el;
    });
    assert.equal(hit,true,'touch directional pad blocked bottom button');
    await page.locator('#go').tap();
    await page.waitForFunction(()=>window.engine.state().hud.lives===1);
    await page.evaluate(()=>window.engine.dispose());
    assert.equal(await page.locator('#inventory').count(),0);
    assert.deepEqual(errors,[]);
    report.push({backend:actual,width,keyboardAndTouchCommands:3,meterValue:3,color,liveSaveError:true,detached:true});
    await page.close();
  }
  const replay=await preview(root,{renderer:'webgl2'});
  try{
    replay.input({commands:['scan','scan']});
    assert.equal((await replay.step(4)).hud.score,2);
    assert.equal((await replay.step(1)).hud.score,2);
  }finally{await replay.stop();}
  // Invalid author data must leave the previous successful web export runnable.
  await writeFile(join(root,'ui.json'),JSON.stringify({...layout,version:99}));
  await assert.rejects(buildProject(root),/ui.json version/);
  assert.deepEqual(JSON.parse(await readFile(join(site,'ui.json'),'utf8')),layout);
  const result={checks:report,invalidLayoutRetainedExport:true,replayCommandsConsumedOnce:true};
  if(process.argv[2]) await writeFile(process.argv[2],JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
}finally{
  await browser?.close();await server?.stop();await rm(root,{recursive:true,force:true});
}
