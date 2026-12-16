const DAY = 86400;
const MAX_IMAGE = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const cookie = 'youngnews_admin';
const types = ['image/png', 'image/jpeg', 'image/webp'];
const mediaKey = /^(?:uploads|exports)\/[a-f0-9-]{36}$/;
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const json = (value, status = 200, extra = {}) => Response.json(value, {status,headers:{...headers,...extra}});
const redirect = (path, extra = {}) => new Response(null, {status:302,headers:{...headers,Location:path,...extra}});

async function signingKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign','verify']);
}
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,'0')).join('');
async function authenticated(request, secret) {
  const value = request.headers.get('Cookie')?.split(/;\s*/).find(pair => pair.startsWith(cookie+'='))?.slice(cookie.length+1);
  const match = /^(\d+)\.([a-f0-9]{64})$/.exec(value || '');
  if (!match || Number(match[1]) <= Date.now()/1000 || !secret) return false;
  const signature = Uint8Array.from(match[2].match(/../g), part => parseInt(part,16));
  return crypto.subtle.verify('HMAC',await signingKey(secret),signature,encoder.encode(match[1]));
}
async function passwordMatches(candidate, secret) {
  if (typeof candidate !== 'string' || candidate.length > 256 || !secret) return false;
  const key = await signingKey(secret);
  const digest = await crypto.subtle.sign('HMAC',key,encoder.encode(candidate));
  return crypto.subtle.verify('HMAC',key,digest,encoder.encode(secret));
}
function sessionCookie(value, age, secure) {
  return `${cookie}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
}
function validProject(project) {
  const text = (value, limit) => typeof value === 'string' && value.length <= limit;
  const color = value => typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value);
  const original = value => !value || /^https?:\/\/[^\s]+$/i.test(value);
  const validLayer = layer => {
    if (!layer || !['text','image'].includes(layer.type) ||
        !['x','y','w','h'].every(key => Number.isFinite(layer[key])) ||
        layer.x<0 || layer.y<0 || layer.w<20 || layer.h<20 ||
        layer.x+layer.w>1080.01 || layer.y+layer.h>1350.01) return false;
    if (layer.type==='image') return typeof layer.src==='string' &&
      (/^\/admin-api\/media\/uploads\/[a-f0-9-]{36}$/.test(layer.src) || /^\/admin\/seed-[1-4]\.png$/.test(layer.src));
    return text(layer.text,2000) && color(layer.color) && [400,700,900].includes(layer.weight) &&
      ['sans-serif','serif','monospace'].includes(layer.font) && ['left','center','right'].includes(layer.align) &&
      Number.isFinite(layer.size) && layer.size>=16 && layer.size<=220;
  };
  return project && text(project.title,500) && text(project.url,1500) && original(project.url) &&
    Array.isArray(project.cards) && project.cards.length===4 &&
    project.cards.every(card => card && color(card.color) && typeof card.flat==='boolean' &&
      Array.isArray(card.layers) && card.layers.length<=24 && card.layers.every(validLayer));
}
function matchesSignature(data, type) {
  const b = new Uint8Array(data);
  if (type==='image/png') return b.length>=24 && hex(b.slice(0,8))==='89504e470d0a1a0a';
  if (type==='image/jpeg') return b.length>=4 && b[0]===255 && b[1]===216 && b[2]===255;
  return b.length>=12 && new TextDecoder().decode(b.slice(0,4))==='RIFF' &&
    new TextDecoder().decode(b.slice(8,12))==='WEBP';
}
async function bytes(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) throw new RangeError();
  const pieces = [];
  let length = 0;
  while (true) {
    const {value,done} = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) { await reader.cancel(); throw new RangeError(); }
    pieces.push(value);
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) { result.set(piece,offset); offset+=piece.length; }
  return result;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const {pathname:path} = url;
    const method = request.method;
    const secure = url.protocol==='https:';
    const secret = env.ADMIN_PASSWORD;
    if (!/^\/admin(?:\/|$|-api(?:\/|$))/.test(path)) {
      if (!/^\/(?:index\.html|briefs\.html|style\.css|manifest\.json|articles\/[a-z-]+\.html|assets\/[a-z0-9-]+\.png)?$/.test(path)) {
        return new Response('Not found',{status:404});
      }
      return env.ASSETS.fetch(path==='/' ? new Request(new URL('/index.html',url),request) : request);
    }
    if (!['GET','HEAD'].includes(method) &&
        (request.headers.get('Origin') !== url.origin || request.headers.get('X-Newsroom-Editor') !== '1')) {
      return json({error:'요청 출처를 확인할 수 없습니다.'},403);
    }
    try {
      if (path==='/admin/login' && method==='GET') return env.ASSETS.fetch(new Request(new URL('/admin/login.html',url),request));
      if (path==='/admin-api/login' && method==='POST') {
        const input=JSON.parse(new TextDecoder().decode(await bytes(request,2048)));
        if (!await passwordMatches(input.password,secret)) return json({error:'로그인 정보가 올바르지 않습니다.'},401);
        const expiry = String(Math.floor(Date.now()/1000)+DAY);
        const sig = hex(await crypto.subtle.sign('HMAC',await signingKey(secret),encoder.encode(expiry)));
        return json({ok:true},200,{'Set-Cookie':sessionCookie(expiry+'.'+sig,DAY,secure)});
      }
      if (!await authenticated(request,secret)) {
        return path.startsWith('/admin-api/') ? json({error:'관리자 로그인이 필요합니다.'},401) : redirect('/admin/login');
      }
      if (path==='/admin') return redirect('/admin/');
      if (path==='/admin-api/logout' && method==='POST') {
        return json({ok:true},200,{'Set-Cookie':sessionCookie('',0,secure)});
      }
      if (path==='/admin-api/project') {
        if (method==='GET') {
          const row = await env.DB.prepare('SELECT document FROM editor_project WHERE id = 1').first();
          return json({project:row ? JSON.parse(row.document) : null});
        }
        if (method==='PUT') {
          const data=JSON.parse(new TextDecoder().decode(await bytes(request,500000)));
          if (!validProject(data)) return json({error:'카드의 문구 또는 배치를 확인해 주세요.'},400);
          await env.DB.prepare('INSERT INTO editor_project (id, document) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET document = excluded.document').bind(JSON.stringify(data)).run();
          return json({ok:true});
        }
        if (method==='DELETE') {
          await env.DB.prepare('DELETE FROM editor_project WHERE id = 1').run();
          return json({ok:true});
        }
      }
      if ((path==='/admin-api/upload' || path==='/admin-api/export') && method==='POST') {
        const type=request.headers.get('Content-Type');
        const exported=path.endsWith('/export');
        if (!types.includes(type) || (exported && type!=='image/png')) return json({error:'PNG, JPEG 또는 WebP 파일을 선택하세요.'},415);
        const data=await bytes(request,MAX_IMAGE);
        if (!matchesSignature(data,type)) return json({error:'지원하는 이미지 파일을 선택하세요.'},400);
        const key=(exported?'exports/':'uploads/')+crypto.randomUUID();
        await env.IMAGES.put(key,data,{httpMetadata:{contentType:type}});
        return json({url:'/admin-api/media/'+key},201);
      }
      if (path.startsWith('/admin-api/media/') && method==='GET') {
        const key=path.slice('/admin-api/media/'.length);
        if (mediaKey.test(key)) {
          const object=await env.IMAGES.get(key);
          if (object) return new Response(object.body,{headers:{...headers,'Content-Type':object.httpMetadata.contentType}});
        }
        return json({error:'이미지를 찾을 수 없습니다.'},404);
      }
      if (path.startsWith('/admin-api/')) return json({error:'요청한 기능을 찾을 수 없습니다.'},404);
      const response=await env.ASSETS.fetch(path==='/admin/' ? new Request(new URL('/admin/index.html',url),request) : request);
      const secured=new Response(response.body,response);
      for (const [name,value] of Object.entries(headers)) secured.headers.set(name,value);
      return secured;
    } catch(error) {
      if (error instanceof RangeError) return json({error:'파일 또는 요청 크기가 너무 큽니다.'},413);
      if (error instanceof SyntaxError) return json({error:'요청 형식이 올바르지 않습니다.'},400);
      console.error('Editor request failed:',error.message);
      return json({error:'저장소에 연결하지 못했습니다.'},503);
    }
  }
};
