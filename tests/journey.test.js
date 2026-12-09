import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {network} from '../journey/network.js';
import {demoNetwork} from '../journey/demo.js';
import {commitOf,draftOf,scanCode} from '../journey/schema.js';
import {advance,effectiveLeg,initialCargo,inspectDraft} from '../journey/handoff.js';
import {cargoDetail,journal,queue} from '../journey/board.js';

const spec=demoNetwork();
const scan=(barcode,action,reason='')=>({barcode,action,reason});
const work=(at,station,...lines)=>({at,station,lines});
const origin=barcode=>work(60,'cgo',scan(barcode,'load'));

function follow(at,station,phase,...items) {
  const result=inspectDraft(spec,phase,work(at,station,...items));
  assert.equal(result.ready,true,JSON.stringify(result.failures));
  const next=new Map(phase);
  for (const event of result.events) next.set(event.id,event.after);
  return next;
}
function mutable() {
  return {stations:structuredClone([...spec.stations.values()]),
    legs:structuredClone([...spec.legs.values()]),cargo:structuredClone([...spec.shipments.values()])};
}

test('目录校验真实连接、货型限制和静态标签冲突',()=>{
  const nonMatching=mutable();
  nonMatching.cargo[0].legs=['east-07','west-21'];
  assert.throws(()=>network(nonMatching),{code:'NETWORK'});
  const notCool=mutable();
  notCool.cargo[1].legs.push('east-07');
  assert.throws(()=>network(notCool),{code:'NETWORK'});
  const early=mutable();
  early.legs[1].closes=632;
  assert.throws(()=>network(early),{code:'NETWORK'});
  const conflicting=mutable();
  conflicting.cargo[0].barcode='c１０００２';
  assert.throws(()=>network(conflicting),{code:'NETWORK'});
  const bounds=mutable();
  bounds.legs[0].lastReceive=571;
  bounds.legs[0].arrival=580;
  assert.throws(()=>network(bounds),{code:'INPUT'});
  const destination=mutable();
  destination.legs[1].to='unknown';
  assert.throws(()=>network(destination),{code:'NETWORK'});
  const count=mutable();
  count.cargo[0].pieces=0;
  assert.throws(()=>network(count),{code:'INPUT'});
});

test('初始货态、扩容样本和货票配置彼此独立',()=>{
  const fixtures=demoNetwork(100);
  assert.equal(fixtures.shipments.size,107);
  assert.equal(fixtures.scans.get('C20001'),'fixture-1');
  assert.equal(fixtures.shipments.get('fixture-4').legs[0],'return-18');
  assert.notEqual(fixtures.digest,spec.digest);
  assert.throws(()=>demoNetwork(201),{code:'INPUT'});
  const first=initialCargo(spec);
  const second=initialCargo(spec);
  assert.equal(first.get('lot-001').custodian,'cgo');
  assert.equal(first.get('lot-004').custodian,'lux');
  assert.equal(first.get('lot-001').phase,'waiting');
  first.get('lot-001').phase='held';
  assert.equal(second.get('lot-001').phase,'waiting');
});

test('扫码数据可规范化，错误动作、原因及时刻在输入层拒绝',()=>{
  const simple=origin(' Ｃ１０００２ ');
  assert.equal(draftOf(simple).lines[0].barcode,'C10002');
  assert.equal(scanCode('c10003'),'C10003');
  const wrong=[
    {station:'cgo',at:'60',lines:simple.lines},
    {station:'cgo',at:-1,lines:simple.lines},
    {station:'CGO',at:30,lines:simple.lines},
    {station:'cgo',at:30,lines:[]},
    {station:'cgo',at:30,lines:Array.from({length:17},()=>scan('C10001','load'))},
    work(20,'cgo',scan('C10002','hold')),
    work(30,'cgo',scan('C10002','load','cleared')),
    work(30,'cgo',scan('C10002','reroute')),
    work(30,'cgo',scan('invalid','load')),
  ];
  for (const input of wrong) assert.throws(()=>draftOf(input),{code:'INPUT'});
  assert.throws(()=>commitOf({requestId:'next',draft:simple,proof:'none'}),{code:'INPUT'});
});

test('一票两段的地面与空中责任交接具有可解释的状态转移',()=>{
  let rows=initialCargo(spec);
  rows=follow(60,'cgo',rows,scan('C10001','load'));
  assert.equal(rows.get('lot-001').custodian,'west-21');
  assert.equal(rows.get('lot-001').phase,'airborne');
  assert.equal(effectiveLeg(spec,rows.get('lot-001')).to,'lux');
  rows=follow(611,'lux',rows,scan('C10001','receive'));
  assert.deepEqual(rows.get('lot-001'),{
    id:'lot-001',index:1,custodian:'lux',phase:'arrived',at:611,held:null,revision:2,
  });
  assert.equal(effectiveLeg(spec,rows.get('lot-001')).id,'east-07');
  rows=follow(650,'lux',rows,scan('C10001','load'));
  rows=follow(880,'bud',rows,scan('C10001','receive'));
  assert.equal(rows.get('lot-001').phase,'finished');
  assert.equal(rows.get('lot-001').custodian,'bud');
  const noFurther=inspectDraft(spec,rows,work(900,'bud',scan('C10001','load')));
  assert.equal(noFurther.failures[0].code,'PHASE');
  assert.equal(noFurther.proof,null);
});

test('时间端点包含，晚于站点窗口及走错方向有不同错误',()=>{
  const base=initialCargo(spec);
  const minimum=inspectDraft(spec,base,work(30,'cgo',scan('C10002','load')));
  assert.equal(minimum.ready,true);
  assert.equal(inspectDraft(spec,base,work(160,'cgo',scan('C10002','load'))).ready,true);
  const late=inspectDraft(spec,base,work(161,'cgo',scan('C10002','load')));
  assert.deepEqual(late.failures[0].detail,{first:30,last:160});
  const lost=inspectDraft(spec,base,work(60,'lux',scan('C10002','load')));
  assert.equal(lost.failures[0].code,'OTHER_STATION');
  assert.equal(lost.failures[0].detail.required,'cgo');
  const airborne=follow(160,'cgo',base,scan('C10002','load'));
  assert.equal(inspectDraft(spec,airborne,work(569,'lux',scan('C10002','receive'))).failures[0].code,'WINDOW');
  assert.equal(inspectDraft(spec,airborne,work(635,'lux',scan('C10002','receive'))).ready,true);
  assert.equal(inspectDraft(spec,airborne,work(636,'lux',scan('C10002','receive'))).ready,false);
});

test('暂停保存原待办阶段，不允许飞行中解封或回写过去',()=>{
  const base=initialCargo(spec);
  const held=follow(70,'cgo',base,scan('C10002','hold','damage'));
  const record=held.get('lot-002');
  assert.deepEqual(record.held,{from:'waiting',reason:'damage',at:70});
  const attempts=[
    {input:work(80,'cgo',scan('C10002','load')),reason:'PHASE'},
    {input:work(69,'cgo',scan('C10002','release','cleared')),reason:'PAST_ACTION'},
    {input:work(75,'lux',scan('C10002','release','cleared')),reason:'OTHER_STATION'},
    {input:work(75,'cgo',scan('C10002','hold','document')),reason:'PHASE'},
  ];
  for (const {input,reason} of attempts) assert.equal(inspectDraft(spec,held,input).failures[0].code,reason);
  const released=advance(spec,record,work(90,'cgo'),scan('C10002','release','cleared'));
  assert.equal(released.phase,'waiting');
  assert.equal(released.held,null);
  assert.equal(released.at,90);
  assert.equal(released.revision,2);
  assert.equal(base.get('lot-002').revision,0);
});

test('预览同时指出重复和未知标签、保留有效项且从不改变货态',()=>{
  const rows=initialCargo(spec);
  const sample=inspectDraft(spec,rows,work(60,'cgo',
    scan('C10001','load'),scan('c10001','load'),scan('C19999','load'),scan('C10004','load')));
  assert.equal(sample.ready,false);
  assert.deepEqual(sample.events.map(item=>item.id),['lot-001']);
  assert.deepEqual(sample.failures.map(item=>[item.index,item.code]),[
    [1,'DUPLICATE_DRAFT'],[2,'UNKNOWN_LABEL'],[3,'OTHER_STATION'],
  ]);
  assert.equal(sample.proof,null);
  assert.equal(rows.get('lot-001').phase,'waiting');
  assert.throws(()=>inspectDraft(spec,rows,work(60,'ukn',scan('C10001','load'))),{code:'STATION'});
});

test('装机改变负责站点筛选，查询同一身份不会把人次重复计入',()=>{
  const current=follow(60,'cgo',initialCargo(spec),scan('C10001','load'));
  const state={rows:current,revision:1,editions:new Map()};
  const before=queue(spec,state,{station:'cgo'});
  const after=queue(spec,state,{station:'lux',phase:'airborne'});
  assert.ok(!before.rows.some(row=>row.id==='lot-001'));
  assert.deepEqual(after.rows.map(row=>row.barcode),['C10001']);
  assert.equal(after.stats.airborne,1);
  assert.equal(after.revision,1);
  const result=queue(spec,state,{term:' Ｃ１０００１ ',kind:'priority'});
  assert.equal(result.rows[0].pending,'lux');
  assert.equal(result.rows[0].pieces,4);
  const detail=cargoDetail(spec,state,'lot-001');
  assert.deepEqual(detail.legs.map(item=>item.id),['west-21','east-07']);
  assert.equal(detail.position.custodian,'west-21');
  assert.deepEqual(journal(spec,state,'lux',20),[]);
  assert.throws(()=>queue(spec,state,{kind:'other'}),{code:'FILTER'});
});
