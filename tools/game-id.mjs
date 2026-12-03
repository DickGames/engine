import {createHash} from 'node:crypto';
import {readFile,realpath} from 'node:fs/promises';
import {exists,projectPath} from './files.mjs';

// The public ID is portable and fits the native runner's hex-encoded directory name.
export async function configuredGameId(project) {
  const file=await projectPath(project,'game.json');
  if (!await exists(file)) return undefined;
  const value=JSON.parse(await readFile(file,'utf8'));
  if (!value || Array.isArray(value) || typeof value!=='object') throw Error('game.json must contain an object');
  if (!Object.hasOwn(value,'id')) return undefined;
  if(typeof value.id!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(value.id))
    throw Error('game.json id must be 1–96 ASCII letters, digits, dots, dashes or underscores, starting with a letter or digit');
  return value.id;
}

export async function nativeGameId(project) {
  const id=await configuredGameId(project);
  if(id) return id;
  // Legacy native checkouts have no publisher ID. Resolve the author's folder
  // before staging; identical Cargo package names can belong to unrelated games.
  const canonical=await realpath(project);
  return 'checkout-'+createHash('sha256').update(canonical).digest('hex').slice(0,40);
}
