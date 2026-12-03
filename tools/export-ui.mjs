import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {exists,projectPath} from './files.mjs';
import {configuredGameId} from './game-id.mjs';
import {validateUILayout} from '../web/ui-layout.mjs';

export async function exportPlayerUI(root,stage,sdk) {
  let html=await readFile(join(sdk,'tools','player.html'),'utf8');
  const id=await configuredGameId(root);
  if(id) html=html.replace('<!-- project-id -->','<meta name="engine-game-id" content="'+id+'">');
  const source=await projectPath(root,'ui.json');
  if(await exists(source)){
    const serialized=await readFile(source,'utf8');
    validateUILayout(JSON.parse(serialized));
    await writeFile(join(stage,'ui.json'),serialized);
    html=html.replace('<!-- project-ui -->','<link rel="game-ui" href="./ui.json">');
  }
  await writeFile(join(stage,'index.html'),html);
}

// Native and web builds use one authoring format and the same validation.
export async function exportNativeUI(root,stage) {
  const path=await projectPath(root,'ui.json');
  if(await exists(path)){
    const text=await readFile(path,'utf8');
    validateUILayout(JSON.parse(text));
    await writeFile(join(stage,'ui.json'),text);
  }
}
