import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {nativeBinary} from '../tools/fixtures/mauri.mjs';

test('CLI and MCP render the same portable panels', t => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const bin = nativeBinary();
  const dir = mkdtempSync(join(tmpdir(),'ui-check-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const fixture = 'crates/ui/examples/relay-state.json';
  const state = JSON.parse(readFileSync(join(cwd,fixture)));
  const run = (args,input) => execFileSync(bin,args,
    {cwd,input,encoding:'utf8',timeout:330000,maxBuffer:32*1024*1024});
  function capture(width,height) {
    const request = {jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'ui_snapshot',arguments:{state,width,height}}};
    return JSON.parse(run(['mcp','examples/relay'],JSON.stringify(request)+'\n')).result;
  }
  function snapshot(width,height) {
    return JSON.parse(run(['call','ui_snapshot','examples/relay',
      JSON.stringify({state,width,height})]));
  }
  assert.equal(capture(0,720).isError,true);
  for (const [width,height] of [[390,844],[1280,720]]) {
    const path = join(dir,'out.png');
    const viaCall = snapshot(width,height);
    assert.equal(viaCall.content[0].mimeType,'image/png');
    const png = Buffer.from(viaCall.content[0].data,'base64');
    writeFileSync(path,png);
    const onDisk = readFileSync(path);
    assert.equal(onDisk.readUInt32BE(16),width);
    assert.equal(onDisk.readUInt32BE(20),height);
    const result = capture(width,height);
    assert.ok(!result.isError,result.content[0].text);
    assert.equal(result.content[0].mimeType,'image/png');
    assert.ok(onDisk.equals(Buffer.from(result.content[0].data,'base64')));
  }
});
