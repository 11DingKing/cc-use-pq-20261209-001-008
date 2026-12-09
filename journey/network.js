import {code,fields,integer,kinds,minute,proof,requireCargo,scanCode} from './schema.js';

function reference(value,map,label) {
  const found=map.get(code(value,label));
  requireCargo(found,'NETWORK',label+'未登记');
  return found;
}

function distinct(map,key,label) {
  requireCargo(!map.has(key),'NETWORK',label+'重复');
}

function segment(input,stations) {
  fields(input,['id','from','to','open','closes','arrival','lastReceive','kinds'],'航段');
  const from=reference(input.from,stations,'发出站').id;
  const to=reference(input.to,stations,'接收站').id;
  const open=minute(input.open);
  const closes=integer(input.closes,open+1,10080,'截收');
  const arrival=integer(input.arrival,closes+1,10080,'到站');
  const lastReceive=integer(input.lastReceive,arrival+1,10080,'接收窗口');
  requireCargo(from!==to && Array.isArray(input.kinds) && input.kinds.length>0 &&
    input.kinds.every(kind=>kinds.includes(kind)),'NETWORK','航段方向或货物资格无效');
  return {id:code(input.id,'航段'),from,to,open,closes,arrival,lastReceive,
    kinds:[...new Set(input.kinds)].sort()};
}

function cargo(input,legs) {
  fields(input,['id','barcode','title','kind','pieces','legs','ref'],'货单');
  const {title,kind}=input;
  requireCargo(typeof title==='string' && title.trim().length>0 && title.length<=60 &&
    kinds.includes(kind),'NETWORK','货单名称或货类无效');
  requireCargo(Array.isArray(input.legs) && input.legs.length>=1 &&
    input.legs.length<=4,'NETWORK','路径至少有一段');
  const chain=input.legs.map(key=>reference(key,legs,'航段'));
  for (let index=0;index<chain.length;index++) {
    const edge=chain[index];
    const before=chain[index-1];
    requireCargo(edge.kinds.includes(kind) && (!before || before.to===edge.from &&
      before.lastReceive<=edge.closes),'NETWORK','货类或中转换段不满足');
  }
  return {id:code(input.id,'货单编号'),barcode:scanCode(input.barcode),title,kind,
    pieces:integer(input.pieces,1,500,'箱数'),legs:chain.map(item=>item.id),
    ref:code(input.ref,'货运参考号')};
}

export function network(input) {
  fields(input,['stations','legs','cargo'],'双枢纽目录');
  const stations=new Map();
  const legs=new Map();
  const shipments=new Map();
  const scans=new Map();
  for (const name of ['stations','legs','cargo']) {
    requireCargo(Array.isArray(input[name]) && input[name].length>0 &&
      input[name].length<=601,'NETWORK','目录数量无效');
  }
  for (const item of input.stations) {
    fields(item,['id','label','offset'],'站点');
    const id=code(item.id,'站点');
    distinct(stations,id,'站点');
    requireCargo(typeof item.label==='string' && item.label.trim() && item.label.length<=40,'NETWORK','站名无效');
    stations.set(id,{id,label:item.label,offset:integer(item.offset,-720,840,'本地时差')});
  }
  for (const item of input.legs) {
    const leg=segment(item,stations);
    distinct(legs,leg.id,'航段');
    legs.set(leg.id,leg);
  }
  for (const item of input.cargo) {
    const row=cargo(item,legs);
    distinct(shipments,row.id,'货单');
    distinct(scans,row.barcode,'扫描标签');
    shipments.set(row.id,row);
    scans.set(row.barcode,row.id);
  }
  const serial={stations:[...stations.values()],legs:[...legs.values()],shipments:[...shipments.values()]};
  return {stations,legs,shipments,scans,digest:proof(serial)};
}
