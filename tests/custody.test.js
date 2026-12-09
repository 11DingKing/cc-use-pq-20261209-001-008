import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {custody} from '../desk/ledger.js';
import {atomicWrite} from '../desk/persistence.js';
import {demoNetwork} from '../journey/demo.js';
import {proof} from '../journey/schema.js';

const demo=demoNetwork();
const line=(barcode,action='load',reason='',leg)=>({barcode,action,reason,...(leg?{leg}:{})});
const group=(station,at,...lines)=>({station,at,lines});
const outgoing=(...ids)=>group('cgo',60,...ids.map(id=>line(id)));

async function disk(t) {
  const dir=await mkdtemp(join(tmpdir(),'cargo-tests-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return join(dir,'custody.json');
}
function command(store,requestId,draft) {
  const view=store.preview(draft);
  assert.equal(view.ready,true);
  return {requestId,draft,proof:view.proof};
}

test('两班组并发共享一票，失败组的其他票仍待装机',async()=>{
  const desk=await custody(demo);
  const first=command(desk,'first-candidate',outgoing('C10001'));
  const second=command(desk,'second-candidate',outgoing('C10001','C10002'));
  const result=await Promise.allSettled([desk.commit(first),desk.commit(second)]);
  assert.equal(result[0].status,'fulfilled');
  assert.equal(result[0].value.number,'handoff-1');
  assert.equal(result[1].status,'rejected');
  assert.equal(result[1].reason.code,'DRAFT_CHANGED');
  const detail=result[1].reason.detail;
  assert.deepEqual(detail.failures.map(item=>item.barcode),['C10001']);
  assert.equal(detail.events[0].id,'lot-002');
  assert.equal(desk.cargo('lot-002').position.phase,'waiting');
  assert.equal(desk.cargo('lot-001').position.phase,'airborne');
  assert.equal(desk.state().revision,1);
  const third=await desk.commit(command(desk,'third-candidate',outgoing('C10002')));
  assert.equal(third.number,'handoff-2');
  assert.deepEqual(desk.journal('cgo',20).map(row=>row.count),[1,1]);
});

test('不相关提交不改变原票资格和预览指纹',async()=>{
  const desk=await custody(demo);
  const left=command(desk,'left',outgoing('C10001','C10005'));
  const right=command(desk,'right',outgoing('C10002'));
  assert.equal((await desk.commit(right)).revision,1);
  const prior=desk.preview(left.draft);
  assert.equal(prior.proof,left.proof);
  const complete=await desk.commit(left);
  assert.equal(complete.revision,2);
  assert.equal(complete.events.length,2);
  assert.equal(complete.events[1].before.revision,0);
  assert.equal(desk.queue({station:'lux',phase:'airborne'}).rows.length,3);
});

test('同确认编号重试在队列和重启后都取得同一凭证',async t=>{
  const filename=await disk(t);
  const desk=await custody(demo,{filename});
  const ready=command(desk,'idempotent',outgoing('C10002'));
  const calls=await Promise.all([desk.commit(ready),desk.commit(ready)]);
  assert.deepEqual(calls.map(row=>row.repeated),[false,true]);
  assert.ok(calls.every(row=>row.number==='handoff-1'));
  const old=await readFile(filename,'utf8');
  const restored=await custody(demo,{filename});
  assert.equal((await restored.commit(ready)).repeated,true);
  assert.equal(await readFile(filename,'utf8'),old);
  await assert.rejects(restored.commit(command(restored,'idempotent',outgoing('C10003'))),{code:'REQUEST_USED'});
  assert.equal(restored.state().revision,1);
  assert.equal(restored.cargo('lot-003').position.phase,'waiting');
});

test('写入失败不会留下部分票、空洞版本或提前读到正式凭证',async t=>{
  const filename=await disk(t);
  const writes=[];
  let resume;
  const wait=new Promise(done=>{resume=done;});
  const desk=await custody(demo,{filename,async writer(file,bytes){
    writes.push(JSON.parse(bytes));
    if (writes.length===1) {
      await wait;
      throw new Error('合成写失败');
    }
    await atomicWrite(file,bytes);
  }});
  const first=desk.commit(command(desk,'fail',outgoing('C10001','C10002')));
  const failed=assert.rejects(first,{code:'PERSIST'});
  const second=desk.commit(command(desk,'success',outgoing('C10001')));
  await new Promise(done=>setImmediate(done));
  assert.equal(writes.length,1);
  assert.equal(desk.state().revision,0);
  assert.equal(desk.cargo('lot-001').position.phase,'waiting');
  assert.throws(()=>desk.receipt('handoff-1'),{code:'UNKNOWN_RECEIPT'});
  resume();
  await failed;
  const accepted=await second;
  assert.equal(accepted.number,'handoff-1');
  assert.deepEqual(writes[1].entries.map(item=>item.request.requestId),['success']);
  assert.equal(desk.cargo('lot-002').position.phase,'waiting');
});

test('篡改后的快照不能用重算摘要跳过业务重放校验',async t=>{
  const filename=await disk(t);
  const desk=await custody(demo,{filename});
  await desk.commit(command(desk,'original',outgoing('C10001')));
  const original=await readFile(filename,'utf8');
  await assert.rejects(custody(demoNetwork(1),{filename}),{code:'ARCHIVE'});
  const broken=JSON.parse(original);
  broken.entries[0].report.events[0].after.phase='finished';
  await writeFile(filename,JSON.stringify(broken));
  await assert.rejects(custody(demo,{filename}),{code:'ARCHIVE'});
  broken.digest=proof(broken.entries);
  await writeFile(filename,JSON.stringify(broken));
  await assert.rejects(custody(demo,{filename}),{code:'ARCHIVE'});
  await writeFile(filename,original);
  const restored=await custody(demo,{filename});
  assert.equal(restored.cargo('lot-001').position.phase,'airborne');
  assert.deepEqual(await readdir(join(filename,'..')),['custody.json']);
});

test('暂停、解除和后续凭证可以回读，上一份 CSV 不受处理变化影响',async t=>{
  const filename=await disk(t);
  const desk=await custody(demo,{filename});
  const paused=await desk.commit(command(desk,'paused',group('cgo',50,line('C10005','hold','damage'))));
  const original=desk.download(paused.number);
  assert.ok(original.startsWith('\ufeff'));
  assert.match(original,/转暂停/);
  assert.match(original,/damage/);
  assert.equal(desk.preview(outgoing('C10005')).failures[0].code,'PHASE');
  const released=await desk.commit(command(desk,'unpaused',group('cgo',80,line('C10005','release','cleared'))));
  assert.equal(released.events[0].after.phase,'waiting');
  const sent=await desk.commit(command(desk,'sent',group('cgo',98,line('C10005'))));
  const received=await desk.commit(command(desk,'receive-lux',group('lux',580,line('C10005','receive'))));
  assert.equal(received.events[0].after.phase,'arrived');
  assert.equal(received.events[0].after.index,1);
  const restored=await custody(demo,{filename});
  assert.equal(restored.download(paused.number),original);
  assert.match(restored.download(sent.number),/装机交运/);
  const path=restored.cargo('lot-005').trail;
  assert.deepEqual(path.map(item=>item.action),['hold','release','load','receive']);
  assert.equal(path[3].at,580);
  assert.equal(path[3].leg,'west-21');
  assert.deepEqual(restored.journal('lux',1).map(item=>item.number),[received.number]);
});

test('站点对账区分区间动作量和当前逾期货态',async()=>{
  const desk=await custody(demo);
  await desk.commit(command(desk,'departed',outgoing('C10001')));
  await desk.commit(command(desk,'pause',group('cgo',90,line('C10002','hold','document'))));
  const origin=desk.balance({station:'cgo',first:60,last:170,limit:1});
  assert.deepEqual(origin.activity,[
    {id:'hold',tickets:1,pieces:3},{id:'load',tickets:1,pieces:4},
  ]);
  assert.equal(origin.receipts.length,1);
  assert.equal(origin.receiptCount,2);
  assert.equal(origin.held[0].reason,'document');
  assert.ok(origin.overdue.some(row=>row.id==='held' && row.pieces===3));
  const destination=desk.balance({station:'lux',first:60,last:640});
  assert.equal(destination.receiptCount,0);
  assert.deepEqual(destination.overdue,[{id:'airborne',tickets:1,pieces:4}]);
  assert.throws(()=>desk.balance({station:'lux',first:99,last:30}),{code:'INPUT'});
});

test('退回与原解封并行时只有实际确认的一条继续，旧解封草稿可辨失效',async t=>{
  const filename=await disk(t);
  const desk=await custody(demo,{filename});
  await desk.commit(command(desk,'send',outgoing('C10001')));
  await desk.commit(command(desk,'receive',group('lux',600,line('C10001','receive'))));
  await desk.commit(command(desk,'pause',group('lux',640,line('C10001','hold','damage'))));
  const routes=desk.returns('C10001',660);
  assert.deepEqual(routes.routes.map(route=>[route.id,route.handoff]),[['return-18',true]]);
  assert.deepEqual(desk.returns('C10001',640).routes.map(route=>route.handoff),[false]);
  const release=command(desk,'release-crew',group('lux',660,line('C10001','release','cleared')));
  const back=command(desk,'return-crew',group('lux',660,
    line('C10001','return','approved','return-18')));
  const order=await Promise.allSettled([desk.commit(back),desk.commit(release)]);
  assert.equal(order[0].status,'fulfilled');
  assert.equal(order[0].value.events[0].after.phase,'returning');
  assert.equal(order[1].reason.code,'DRAFT_CHANGED');
  assert.equal(order[1].reason.detail.failures[0].code,'PHASE');
  assert.equal(desk.cargo('lot-001').position.phase,'returning');
  await assert.rejects(desk.commit(release),{code:'DRAFT_CHANGED'});
  assert.equal((await desk.journal('lux',20)).find(row=>row.number===order[0].value.number).count,1);
});
