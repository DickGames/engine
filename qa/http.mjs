// Serve only explicit release roots. Cache state is controlled by browser contexts.
import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { gzipSync } from 'node:zlib';

const types = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.css':'text/css','.pck':'application/octet-stream','.glb':'model/gltf-binary'};
export async function serveRoots(mapping, host='127.0.0.1', extra) {
  const roots = new Map(await Promise.all(Object.entries(mapping).map(async ([name,path])=>[name,await realpath(path)])));
  const cache = new Map();
  const server = createServer(async (req,res) => {
    try {
      const url = new URL(req.url,'http://localhost');
      if (extra && await extra(req,res,url)) return;
      if (url.pathname === "/favicon.ico") { res.writeHead(204).end(); return; }
      if(req.method!=='GET' && req.method!=='HEAD') {res.writeHead(405).end();return;}
      const [group,...parts]=decodeURIComponent(url.pathname).slice(1).split('/');
      const base=roots.get(group); if(!base){res.writeHead(404).end();return;}
      let path=await realpath(resolve(base,parts.join('/')||'.'));
      if ((await stat(path)).isDirectory()) path=await realpath(resolve(path,'index.html'));
      if (!path.startsWith(base+sep)) {res.writeHead(403).end();return;}
      const ext=extname(path);
      const zipped=/\bgzip\b/.test(req.headers['accept-encoding']||'') && !['.png','.jpg','.webp'].includes(ext);
      const key=path+(zipped?'#gzip':'');
      if(!cache.has(key)) {const bytes=await readFile(path);cache.set(key,zipped?gzipSync(bytes,{level:6}):bytes);}
      const body=cache.get(key);
      res.writeHead(200,{'Content-Type':types[ext]||'application/octet-stream','Content-Length':body.length,
        'Cache-Control':'public,max-age=86400',Vary:'Accept-Encoding', ...(zipped?{'Content-Encoding':'gzip'}:{})});
      res.end(req.method==='HEAD'?undefined:body);
    }catch{if(!res.headersSent)res.writeHead(404);res.end();}
  });
  await new Promise((ok,bad)=>server.once('error',bad).listen(0,host,ok));
  return {server,port:server.address().port};
}
