import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectPath} from './files.mjs';
import {validateUILayout} from '../web/ui-layout.mjs';

// Compile only the trusted SDK. Project input is validated data, never a build script.
export async function snapshot(root, state, width=1280, height=720) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw Error('Expected a state object');
  if (![width,height].every(n=>Number.isInteger(n)&&n>=1&&n<=4096)) throw Error('Dimensions must be integers from 1 to 4096');
  const source=await readFile(await projectPath(root,'ui.json'),'utf8');
  validateUILayout(JSON.parse(source));
  const dir=await mkdtemp(join(tmpdir(),'engine-ui-'));
  try {
    const layout=join(dir,'ui.json'), data=join(dir,'state.json'), out=join(dir,'preview.png');
    await writeFile(layout,source);
    await writeFile(data,JSON.stringify(state));
    await promisify(execFile)('cargo',['run','--quiet','--locked','-p','engine-ui','--example','ui_snapshot','--',layout,data,String(width),String(height),out],
      {cwd:fileURLToPath(new URL('../',import.meta.url)),timeout:300000});
    return await readFile(out);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}
