import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, sep, extname} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import worker from './worker.mjs';

const workspace=fileURLToPath(new URL('../',import.meta.url));
const storage=resolve(workspace,'source-watch/.admin-data');
const exportFolder=resolve(workspace,'newsroom-public');
const assets=existsSync(exportFolder) ? exportFolder : workspace;
await mkdir(storage,{recursive:true,mode:0o700});
for (const directory of ['uploads','exports']) await mkdir(resolve(storage,directory),{recursive:true,mode:0o700});
const db=new DatabaseSync(resolve(storage,'cards.sqlite'));
db.exec(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.json':'application/json','.png':'image/png'};
const env={
  ADMIN_PASSWORD:(await readFile(resolve(workspace,'.youngnews-admin-password'),'utf8')).trim(),
  DB:{prepare(sql){
    const stmt=db.prepare(sql);
    return {first:()=>stmt.get(),run:()=>stmt.run(),bind:(...args)=>({run:()=>stmt.run(...args)})};
  }},
  IMAGES:{
    async put(key,data,{httpMetadata}){
      await writeFile(resolve(storage,key),data);
      await writeFile(resolve(storage,key+'.type'),httpMetadata.contentType);
    },
    async get(key){
      try {
        const type=await readFile(resolve(storage,key+'.type'),'utf8');
        return {body:await readFile(resolve(storage,key)),httpMetadata:{contentType:type}};
      } catch(error){if(error.code==='ENOENT') return null;throw error;}
    },
  },
  ASSETS:{async fetch(request){
    const path=resolve(assets,'.'+decodeURIComponent(new URL(request.url).pathname));
    if (!path.startsWith(assets+sep)) return new Response('Not found',{status:404});
    try {
      return new Response(await readFile(path),{headers:{'Content-Type':mime[extname(path)]||'application/octet-stream'}});
    } catch(error){
      if(['ENOENT','EISDIR'].includes(error.code)) return new Response('Not found',{status:404});
      throw error;
    }
  }},
};
const server=createServer(async (incoming,outgoing)=>{
  try {
    const origin=new URL(incoming.headers['x-editor-origin']);
    const url=new URL(incoming.url,origin);
    if (url.origin!==origin.origin) {outgoing.writeHead(400).end();return;}
    const opts={method:incoming.method,headers:incoming.headers};
    if (!['GET','HEAD'].includes(incoming.method)) {
      opts.body=Readable.toWeb(incoming);
      opts.duplex='half';
    }
    const response=await worker.fetch(new Request(url,opts),env);
    outgoing.writeHead(response.status,Object.fromEntries(response.headers));
    if (response.body && incoming.method!=='HEAD') Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch(error){
    console.error('Local editor:',error.message);
    if (!outgoing.headersSent) outgoing.writeHead(503);
    outgoing.end();
  }
});
server.listen(8081,'127.0.0.1',()=>{
  const app=spawn('python3',['-B','server.py'],{cwd:resolve(workspace,'source-watch'),stdio:'inherit'});
  for (const signal of ['SIGTERM','SIGINT']) {
    process.on(signal,()=>{ app.kill(signal); server.close(); });
  }
  app.on('exit',code=>{ server.close(); process.exitCode=code ?? 0; });
});
