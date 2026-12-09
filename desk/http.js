import http from 'node:http';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync,brotliCompressSync} from 'node:zlib';
import {CargoError,requireCargo} from '../journey/schema.js';
import {options} from '../journey/board.js';
import {demoNetwork} from '../journey/demo.js';
import {shell} from '../ui/shell.js';
import {custody} from './ledger.js';

function reply(response,status,type,source,headers={}) {
  const data=Buffer.isBuffer(source) ? source : Buffer.from(source);
  for (const [key,value] of Object.entries({
    'Content-Type':type,'Content-Length':data.length,'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',...headers,
  })) response.setHeader(key,value);
  response.writeHead(status);
  response.end(data);
}

function json(response,status,source) {
  reply(response,status,'application/json; charset=utf-8',JSON.stringify(source));
}

async function receive(request) {
  requireCargo(request.headers['content-type']?.split(';')[0]==='application/json',
    'MEDIA','交接请求应为 JSON',415);
  const chunks=[];
  let bytes=0;
  for await (const item of request) {
    bytes+=item.length;
    if (bytes<=12000) chunks.push(item);
  }
  requireCargo(bytes<=12000,'BODY_LIMIT','请求超过长度限制',413);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new CargoError('INPUT','无法解析交接内容');
  }
}

function encoding(request) {
  const weights=String(request.headers['accept-encoding'] ?? '').split(',').map(value=>{
    const [name,...attrs]=value.trim().split(';');
    const quality=attrs.find(item=>item.trim().startsWith('q='));
    return {name,weight:quality ? Number(quality.trim().slice(2)):1};
  });
  return weights.filter(item=>item.weight>0 && ['gzip','br'].includes(item.name))
    .sort((a,b)=>b.weight-a.weight || a.name.localeCompare(b.name))[0]?.name ?? 'identity';
}

async function loadRelease(directory) {
  const manifest=JSON.parse(await readFile(join(directory,'manifest.json'),'utf8'));
  const paths=new Map();
  for (const [file,item] of Object.entries(manifest.assets)) {
    const content=await readFile(join(directory,file));
    requireCargo(content.length===item.bytes && createHash('sha256').update(content).digest('hex')===item.sha256,'RELEASE','发布包与清单不匹配',500);
    paths.set('/assets/'+file,{content,type:item.type,br:brotliCompressSync(content),gzip:gzipSync(content)});
  }
  return {manifest,paths};
}

export async function launch(directory,{port=0,extra=0,filename,writer,delay}={}) {
  const {manifest,paths}=await loadRelease(directory);
  const spec=demoNetwork(extra);
  const ledger=await custody(spec,{filename,writer});
  const sockets=new Set();
  const traffic=[];
  async function get(request,response,url) {
    const path=url.pathname;
    if (paths.has(path)) {
      const found=paths.get(path);
      const mode=encoding(request);
      reply(response,200,found.type,mode==='identity' ? found.content:found[mode],{
        'Cache-Control':'public, max-age=31536000, immutable','Vary':'Accept-Encoding',
        ...(mode==='identity'?{}:{'Content-Encoding':mode}),
      });
    } else if (path==='/') {
      reply(response,200,'text/html; charset=utf-8',shell(manifest),{
        'X-Cargo-Release':manifest.id,
        'Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      });
    } else if (path==='/api/queue') {
      const query=Object.fromEntries(['station','kind','phase','term'].map(key=>[key,url.searchParams.get(key) ?? '']));
      json(response,200,ledger.queue(query));
    } else if (path==='/api/options') {
      json(response,200,options(spec));
    } else if (path.startsWith('/api/cargo/')) {
      json(response,200,ledger.cargo(path.slice('/api/cargo/'.length)));
    } else if (path.startsWith('/api/returns/')) {
      const at=url.searchParams.get('at');
      json(response,200,ledger.returns(path.slice('/api/returns/'.length),
        at===null ? undefined : Number(at)));
    } else if (path==='/api/balance') {
      json(response,200,ledger.balance({
        station:url.searchParams.get('station'),first:Number(url.searchParams.get('first') ?? 0),
        last:Number(url.searchParams.get('last') ?? 1440),limit:Number(url.searchParams.get('limit') ?? 80),
      }));
    } else if (path==='/api/custody') {
      json(response,200,ledger.journal(url.searchParams.get('station') ?? '',Number(url.searchParams.get('limit') ?? 20)));
    } else if (path.startsWith('/api/custody/')) {
      const number=path.slice('/api/custody/'.length);
      if (number.endsWith('.csv')) {
        reply(response,200,'text/csv; charset=utf-8',ledger.download(number.slice(0,-4)),{
          'Content-Disposition':'attachment; filename="'+number+'"',
        });
      } else json(response,200,ledger.receipt(number));
    } else if (path==='/favicon.ico') reply(response,204,'text/plain','');
    else throw new CargoError('NOT_FOUND','页面或数据不存在',404);
  }

  const handler=http.createServer(async (request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1');
    response.on('finish',()=>{
      traffic.push({path:url.pathname,method:request.method,status:response.statusCode,
        bytes:Number(response.getHeader('Content-Length') ?? 0)});
    });
    try {
      await delay?.(request,url);
      if (request.method==='GET') await get(request,response,url);
      else if (request.method==='POST' && url.pathname==='/api/preview') {
        json(response,200,ledger.preview(await receive(request)));
      } else if (request.method==='POST' && url.pathname==='/api/confirm') {
        const receipt=await ledger.commit(await receive(request));
        json(response,receipt.repeated?200:201,receipt);
      } else throw new CargoError('METHOD','不支持此办理方式',405);
    } catch (error) {
      const known=error instanceof CargoError;
      json(response,known?error.status:500,{
        code:known?error.code:'INTERNAL',message:known?error.message:'暂时不能办理交接',
        ...(known && error.detail ? {detail:error.detail}:{}),
      });
    }
  });
  handler.on('connection',socket=>{
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
  });
  await new Promise((resolve,reject)=>{
    handler.once('error',reject);
    handler.listen(port,'127.0.0.1',resolve);
  });
  return {
    url:'http://127.0.0.1:'+handler.address().port,traffic,manifest,ledger,
    close() {
      const closed=new Promise(done=>handler.close(done));
      for (const socket of sockets) socket.destroy();
      return closed;
    },
  };
}
