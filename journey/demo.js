import {network} from './network.js';
import {integer} from './schema.js';

export function demoNetwork(extra=0) {
  integer(extra,0,200,'演示扩展货单数量');
  const stations=[
    {id:'cgo',label:'郑州货站',offset:480},
    {id:'lux',label:'卢森堡货站',offset:60},
    {id:'bud',label:'布达佩斯货站',offset:60},
  ];
  const legs=[
    {id:'west-21',from:'cgo',to:'lux',open:30,closes:160,arrival:570,lastReceive:635,
      kinds:['standard','cool','priority']},
    {id:'east-07',from:'lux',to:'bud',open:630,closes:700,arrival:830,lastReceive:910,
      kinds:['standard','priority']},
    {id:'return-18',from:'lux',to:'cgo',open:650,closes:755,arrival:1390,lastReceive:1460,
      kinds:['standard','cool','priority']},
  ];
  const cargo=[
    {id:'lot-001',barcode:'C10001',title:'测量仪器箱',kind:'priority',pieces:4,legs:['west-21','east-07'],ref:'ref-a'},
    {id:'lot-002',barcode:'C10002',title:'恒温样品箱',kind:'cool',pieces:3,legs:['west-21'],ref:'ref-b'},
    {id:'lot-003',barcode:'C10003',title:'工艺材料箱',kind:'standard',pieces:7,legs:['west-21'],ref:'ref-c'},
    {id:'lot-004',barcode:'C10004',title:'回程测量组件',kind:'priority',pieces:2,legs:['return-18'],ref:'ref-d'},
    {id:'lot-005',barcode:'C10005',title:'纺织制品',kind:'standard',pieces:9,legs:['west-21','east-07'],ref:'ref-e'},
    {id:'lot-006',barcode:'C10006',title:'电子包装件',kind:'standard',pieces:5,legs:['west-21'],ref:'ref-f'},
    {id:'lot-007',barcode:'C10007',title:'返程展具',kind:'standard',pieces:6,legs:['return-18'],ref:'ref-g'},
  ];
  for (let index=1;index<=extra;index++) {
    cargo.push({
      id:'fixture-'+index,barcode:'C'+(20000+index),title:'合成转运装备 '+index,
      kind:'standard',pieces:1+index%12,legs:index%4 ? ['west-21'] : ['return-18'],ref:'fixture-ref-'+index,
    });
  }
  return network({stations,legs,cargo});
}
