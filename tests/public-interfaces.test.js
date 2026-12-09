import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assemble,staticClosure} from '../delivery/build.js';
import {launch} from '../desk/http.js';
import {readPending,savePending} from '../ui/pending.js';
import {analyze} from '../checks/resources.js';
import {compare} from '../checks/compare.js';

async function workspace(t) {
  const directory=await mkdtemp(join(tmpdir(),'cargo-interface-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  return directory;
}

async function service(t,config={}) {
  const directory=await workspace(t);
  const manifest=await assemble(directory);
  const desk=await launch(directory,config);
  t.after(()=>desk.close());
  return {desk,manifest,directory};
}

function post(desk,path,payload) {
  return fetch(desk.url+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
}

test('队列、静态发布和筛选各有明确缓存及内容契约',async t=>{
  const {desk,manifest}=await service(t,{extra:90});
  const page=await fetch(desk.url);
  const body=await page.text();
  assert.equal(page.headers.get('x-cargo-release'),manifest.id);
  assert.match(body,/<h1>货运交接台/);
  assert.ok(body.includes(manifest.entry));
  assert.ok(!body.includes('scans-'));
  assert.match(page.headers.get('content-security-policy'),/default-src 'self'/);
  const downloaded=await fetch(desk.url+'/assets/'+manifest.entry,{headers:{'accept-encoding':'br, gzip;q=0.2'}});
  assert.equal(downloaded.headers.get('content-encoding'),'br');
  assert.match(downloaded.headers.get('cache-control'),/immutable/);
  assert.equal((await downloaded.arrayBuffer()).byteLength,manifest.assets[manifest.entry].bytes);
  const all=await fetch(desk.url+'/api/queue');
  const raw=await all.text();
  assert.equal(Buffer.byteLength(raw),Number(all.headers.get('content-length')));
  assert.equal(JSON.parse(raw).rows.length,97);
  assert.equal(all.headers.get('cache-control'),'no-store');
  const selected=await (await fetch(desk.url+'/api/queue?kind=cool&station=cgo')).json();
  assert.deepEqual(selected.rows.map(row=>row.id),['lot-002']);
  const empty=await fetch(desk.url+'/api/queue?kind=unknown');
  assert.equal(empty.status,400);
  assert.equal((await empty.json()).code,'FILTER');
  assert.ok(desk.traffic.some(row=>row.path==='/api/queue' && row.bytes===Buffer.byteLength(raw)));
});

test('用户公开 HTTP 路径保留预览、确认、旧稿失败和可下载凭证',async t=>{
  const {desk}=await service(t);
  const input={station:'cgo',at:60,lines:[{barcode:'C10001',action:'load'},{barcode:'C10002',action:'load'}]};
  const response=await post(desk,'/api/preview',input);
  const prepared=await response.json();
  assert.equal(response.status,200);
  assert.ok(prepared.ready);
  const command={requestId:'network-journey',draft:input,proof:prepared.proof};
  const before=await (await fetch(desk.url+'/api/cargo/lot-002')).json();
  assert.equal(before.position.phase,'waiting');
  const success=await post(desk,'/api/confirm',command);
  assert.equal(success.status,201);
  const receipt=await success.json();
  assert.equal(receipt.events.length,2);
  const stale=await post(desk,'/api/confirm',{...command,requestId:'stale-draft'});
  assert.equal(stale.status,409);
  assert.deepEqual((await stale.json()).detail.failures.map(item=>item.code),['PHASE','PHASE']);
  const replay=await post(desk,'/api/confirm',command);
  assert.equal(replay.status,200);
  assert.equal((await replay.json()).repeated,true);
  const download=await fetch(desk.url+'/api/custody/'+receipt.number+'.csv');
  assert.equal(download.headers.get('content-disposition'),'attachment; filename="handoff-1.csv"');
  assert.match(await download.text(),/C10001.*装机交运/);
  const history=await (await fetch(desk.url+'/api/custody?station=cgo')).json();
  assert.equal(history.length,1);
  assert.equal(history[0].count,2);
  const panels=await (await fetch(desk.url+'/api/balance?station=cgo&first=0&last=160')).json();
  assert.equal(panels.activity[0].pieces,7);
  assert.equal(panels.current.some(row=>row.id==='airborne'),false);
  assert.equal((await fetch(desk.url+'/api/custody/missing')).status,404);
});

test('异常请求通过实际 HTTP 入口说明原因，档案并未改变',async t=>{
  const {desk}=await service(t);
  const cases=[
    {method:'POST',type:'text/plain',body:'{}',status:415,code:'MEDIA'},
    {method:'POST',type:'application/json',body:'{',status:400,code:'INPUT'},
    {method:'POST',type:'application/json',body:'x'.repeat(13000),status:413,code:'BODY_LIMIT'},
    {method:'PUT',type:'application/json',body:'{}',status:405,code:'METHOD'},
  ];
  for (const row of cases) {
    const response=await fetch(desk.url+'/api/preview',{
      method:row.method,body:row.body,headers:{'content-type':row.type},
    });
    assert.equal(response.status,row.status);
    assert.equal((await response.json()).code,row.code);
  }
  assert.equal((await fetch(desk.url+'/missing')).status,404);
  assert.equal(desk.ledger.state().revision,0);
});

test('实际构建对比分清浏览器入口、功能块和样式文件大小',async t=>{
  const directory=await workspace(t);
  const full=await assemble(join(directory,'full'),'full');
  const split=await assemble(join(directory,'split'));
  const splitModules=Object.values(split.assets).flatMap(item=>item.modules ?? []);
  const fullModules=Object.values(full.assets).flatMap(item=>item.modules ?? []);
  assert.ok(fullModules.includes('returns.js'));
  assert.ok(splitModules.includes('returns.js'));
  assert.ok(!split.initial.flatMap(file=>split.assets[file].modules).includes('returns.js'));
  assert.ok(!split.initial.flatMap(file=>split.assets[file].modules).includes('scans.js'));
  assert.ok(split.initialGzip<full.initialGzip);
  assert.notEqual(full.id,split.id);
  const reachable=staticClosure(split.entry,split.assets);
  assert.deepEqual(reachable,split.initial);
  const initialModules=reachable.flatMap(file=>split.assets[file].modules);
  assert.ok(initialModules.includes('overview.js'));
  assert.ok(!initialModules.includes('scans.js'));
  assert.ok(!initialModules.includes('evidence.js'));
  assert.ok(full.assets[full.entry].modules.includes('scans.js'));
  for (const [file,item] of Object.entries(split.assets)) {
    assert.equal((await readFile(join(directory,'split',file))).length,item.bytes);
  }
  assert.throws(()=>staticClosure('bad',split.assets),/缺少脚本/);
  await assert.rejects(assemble(directory,'unknown'),/模式无效/);
  const path=join(directory,'split',split.css);
  const expected=await readFile(path);
  const different=Buffer.from(expected);
  different[0]^=0x01;
  assert.equal(expected.length,different.length);
  await writeFile(path,different);
  await assert.rejects(launch(join(directory,'split')),{code:'RELEASE'});
  await writeFile(path,expected);
  const restored=await launch(join(directory,'split'));
  try {
    assert.equal((await fetch(restored.url)).status,200);
  } finally {
    await restored.close();
  }
});

test('当前会话恢复待确认请求，关账后删除暂存且容忍浏览器禁存储',()=>{
  const saved=new Map();
  const storage={
    getItem:key=>saved.get(key),
    setItem:(key,value)=>saved.set(key,value),
    removeItem:key=>saved.delete(key),
  };
  const draft={station:'cgo',at:75,lines:[{barcode:'C10002',action:'hold',reason:'damage'}]};
  const pending={requestId:'kept',draft,proof:'a'.repeat(64)};
  savePending(storage,draft,pending);
  assert.deepEqual(readPending(storage),{...draft,pending});
  const ret={station:'lux',at:660,lines:[{barcode:'C10001',action:'return',reason:'approved',leg:'return-18'}]};
  savePending(storage,ret,pending);
  assert.deepEqual(readPending(storage),{...ret,pending});
  savePending(storage,{station:'lux',at:660,lines:[{barcode:'C10001',action:'return',
    reason:'approved'}]},null);
  assert.equal(readPending(storage),null);
  savePending(storage,{...draft,lines:[]},null);
  assert.equal(readPending(storage),null);
  const blocked={getItem(){throw new Error('disabled');},setItem(){throw new Error('disabled');}};
  savePending(blocked,draft,pending);
  assert.equal(readPending(blocked),null);
  savePending(storage,{...draft,at:10081},pending);
  assert.equal(readPending(storage),null);
  savePending(storage,{...draft,lines:[{...draft.lines[0],barcode:'bad'}]},pending);
  assert.equal(readPending(storage),null);
});

test('实测报告检查阶段资源，发布对照要求同等业务字节',()=>{
  const file='overview.js';
  const asset={modules:['overview.js'],bytes:300};
  const manifest={mode:'full',assets:{[file]:asset},initial:[file]};
  const resource=(path,at,decoded=40)=>({path,at,end:at+1,decoded,encoded:decoded,bytes:decoded+300});
  const trace={
    html:660,marks:{'queue-ready':30,'detail-request':40,'cargo-data-ready':59,
      'work-request':70,'work-ready':90,'preview-request':100,'preview-ready':120,
      'confirm-request':130,'confirm-ready':150,'records-request':160,'log-data-ready':170},
    resources:[
      resource('/assets/'+file,5,300),resource('/api/options',14),resource('/api/cargo/lot-001',42),
      resource('/api/preview',103),resource('/api/confirm',131),resource('/api/custody',161),
    ],
    tasks:[{at:11,ms:57}],shifts:[{at:25,value:.1}],
  };
  const observed=analyze(trace,manifest);
  assert.equal(observed.phases[0].transferred,1600);
  assert.equal(observed.phases[0].blocking,7);
  assert.equal(observed.firstShift,.1);
  const without={...trace,resources:trace.resources.filter(item=>item.path!=='/api/preview')};
  assert.throws(()=>analyze(without,manifest),/真实业务请求/);
  assert.throws(()=>analyze({...trace,marks:{...trace.marks,'preview-ready':90}},manifest),/阶段标记/);
  const pair=[{...manifest,initialGzip:1000},{mode:'split',initialGzip:600}];
  const experiments=[];
  for (const load of ['desktop','slow']) {
    for (const mode of ['full','split']) {
      const evidence=structuredClone(observed);
      evidence.phases[0].transferred=mode==='full'?3000:2200;
      experiments.push({load,mode,browser:'same',rows:7,evidence,result:{confirmed:2},
        api:[{method:'GET',path:'/api/queue',status:200,bytes:65}]});
    }
  }
  assert.deepEqual(compare(pair,experiments).map(row=>row.splitBytes),[2200,2200]);
  experiments[1].api[0].bytes++;
  assert.throws(()=>compare(pair,experiments),{code:'ERR_ASSERTION'});
});

test('真实 HTTP 可核对暂停货件的退回路线并拒绝非暂缓续程货件',async t=>{
  const {desk}=await service(t);
  const send={station:'cgo',at:60,lines:[{barcode:'C10001',action:'load'}]};
  const prepared=await (await post(desk,'/api/preview',send)).json();
  await post(desk,'/api/confirm',{requestId:'s1',draft:send,proof:prepared.proof});
  const arrived={station:'lux',at:600,lines:[{barcode:'C10001',action:'receive'}]};
  const second=await (await post(desk,'/api/preview',arrived)).json();
  await post(desk,'/api/confirm',{requestId:'s2',draft:arrived,proof:second.proof});
  const missing=await fetch(desk.url+'/api/returns/C10001?at=660');
  assert.equal(missing.status,409);
  assert.equal((await missing.json()).code,'PHASE');
  const held={station:'lux',at:640,lines:[{barcode:'C10001',action:'hold',reason:'damage'}]};
  const third=await (await post(desk,'/api/preview',held)).json();
  await post(desk,'/api/confirm',{requestId:'s3',draft:held,proof:third.proof});
  const open=await (await fetch(desk.url+'/api/returns/C10001?at=660')).json();
  assert.equal(open.inbound.leg,'west-21');
  assert.equal(open.inbound.heldSince,640);
  assert.equal(open.shipment.title,'测量仪器箱');
  assert.deepEqual(open.routes.map(route=>[route.id,route.handoff]),[['return-18',true]]);
  assert.deepEqual(open.routes[0].kinds,['cool','priority','standard']);
  const early=await (await fetch(desk.url+'/api/returns/C10001?at=640')).json();
  assert.deepEqual(early.routes.map(route=>route.handoff),[false]);
  const late=await (await fetch(desk.url+'/api/returns/C10001?at=756')).json();
  assert.deepEqual(late.routes.map(route=>route.handoff),[false]);
  const latest=await (await fetch(desk.url+'/api/returns/C10001')).json();
  assert.equal(latest.at,undefined);
  assert.deepEqual(latest.routes.map(route=>route.handoff),[true]);
  const invalid=await fetch(desk.url+'/api/returns/C10001?at=10081');
  assert.equal(invalid.status,400);
  assert.equal((await invalid.json()).code,'INPUT');
  const unknown=await fetch(desk.url+'/api/returns/C19999?at=660');
  assert.equal(unknown.status,404);
  const direct=await fetch(desk.url+'/api/returns/lot-002?at=660');
  assert.equal(direct.status,409);
  assert.equal((await direct.json()).code,'PHASE');
  assert.equal(desk.ledger.state().revision,3);
});
