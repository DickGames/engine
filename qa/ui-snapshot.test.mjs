import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('CLI and MCP render the same portable panels', t => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(),'ui-check-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const fixture = 'crates/ui/examples/relay-state.json';
  const state = JSON.parse(readFileSync(join(cwd,fixture)));
  const run = (args,input) => execFileSync(process.execPath,['tools/cli.mjs',...args],
    {cwd,input,encoding:'utf8',timeout:330000});
  function capture(width,height) {
    const request = {jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'ui_snapshot',arguments:{state,width,height}}};
    return JSON.parse(run(['mcp','examples/relay'],JSON.stringify(request)+'\n')).result;
  }
  assert.equal(capture(0,720).isError,true);
  for (const [width,height] of [[390,844],[1280,720]]) {
    const path = join(dir,'out.png');
    run(['ui-snapshot','examples/relay',fixture,path,String(width),String(height)]);
    const png = readFileSync(path);
    assert.equal(png.readUInt32BE(16),width);
    assert.equal(png.readUInt32BE(20),height);
    const result = capture(width,height);
    assert.ok(!result.isError,result.content[0].text);
    assert.equal(result.content[0].mimeType,'image/png');
    assert.ok(png.equals(Buffer.from(result.content[0].data,'base64')));
  }
});
