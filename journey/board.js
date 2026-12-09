import {kindLabel,phaseLabel} from './labels.js';
import {code,integer,kinds,phases,requireCargo} from './schema.js';
import {effectiveLeg} from './handoff.js';

function counters() {
  return {waiting:0,airborne:0,arrived:0,held:0,returning:0,finished:0};
}

export function options(spec) {
  return {stations:[...spec.stations.values()],kinds:kinds.map(id=>({id,label:kindLabel[id]})),
    phases:phases.map(id=>({id,label:phaseLabel[id]}))};
}

export function summarize(spec,state) {
  return {
    revision:state.revision,total:spec.shipments.size,activity:state.editions.size,
    stations:[...spec.stations.values()].map(station=>({...station})),
  };
}

function matches(row,kind,phase,station,term) {
  if (phase && row.phase!==phase || kind && row.kind!==kind) return false;
  if (station && row.pending!==station) return false;
  return !term || [row.id,row.title,row.barcode].some(value=>value.toLowerCase().includes(term));
}

export function queue(spec,state,query={}) {
  const {station='',kind='',phase='',term=''}=query;
  requireCargo(!station || spec.stations.has(station),'STATION','站点不存在',404);
  requireCargo((!kind || kinds.includes(kind)) && (!phase || phases.includes(phase)) &&
    term.length<=60,'FILTER','队列筛选条件不存在');
  const normalized=term.normalize('NFKC').trim().toLowerCase();
  const rows=[];
  const stats=counters();
  for (const row of state.rows.values()) {
    const item=spec.shipments.get(row.id);
    const leg=effectiveLeg(spec,row);
    const pending=row.phase==='airborne' || row.phase==='returning' ? leg.to : row.custodian;
    const result={id:row.id,barcode:item.barcode,title:item.title,kind:item.kind,
      pieces:item.pieces,phase:row.phase,leg:leg.id,pending,revision:row.revision};
    if (!matches(result,kind,phase,station,normalized)) continue;
    rows.push(result);
    stats[row.phase]++;
  }
  rows.sort((a,b)=>a.id.localeCompare(b.id));
  return {revision:state.revision,rows,stats};
}

function availableRoutes(spec,shipment,row) {
  const inbound=spec.legs.get(shipment.legs[row.index-1]);
  return [...spec.legs.values()].filter(route=>route.from===row.custodian && route.to===inbound.from &&
    route.kinds.includes(shipment.kind));
}

function cargoId(spec,value) {
  if (typeof value==='string' && /^C\d{5}$/i.test(value)) {
    const key=spec.scans.get(value.toUpperCase());
    requireCargo(key,'UNKNOWN_LABEL','找不到该扫码标签',404);
    return key;
  }
  return code(value,'货单编号');
}

export function returnRoutes(spec,state,id,at) {
  const key=cargoId(spec,id);
  const shipment=spec.shipments.get(key);
  requireCargo(shipment,'UNKNOWN_CARGO','该票货单不存在',404);
  const row=state.rows.get(key);
  if (at!==undefined) integer(at,0,10080,'退运核对时刻');
  requireCargo(row.phase==='held' && row.held.from==='arrived','PHASE','只有暂缓续程的货件可以退回',409);
  const inbound=spec.legs.get(shipment.legs[row.index-1]);
  if (at===undefined) {
    return {id:row.id,phase:row.phase,barcode:shipment.barcode,station:row.custodian,
      shipment:{title:shipment.title,kind:shipment.kind,pieces:shipment.pieces},
      inbound:{leg:inbound.id,station:inbound.from,heldSince:row.held.at},
      routes:availableRoutes(spec,shipment,row).map(route=>({...route,handoff:true}))};
  }
  const routes=availableRoutes(spec,shipment,row)
    .map(route=>({...route,handoff:at>=route.open && at<=route.closes}));
  return {
    id:row.id,phase:row.phase,barcode:shipment.barcode,station:row.custodian,at,
    shipment:{title:shipment.title,kind:shipment.kind,pieces:shipment.pieces},
    inbound:{leg:inbound.id,station:inbound.from,heldSince:row.held.at},
    routes,
  };
}

export function cargoDetail(spec,state,id) {
  const shipment=spec.shipments.get(code(id,'货单编号'));
  requireCargo(shipment,'UNKNOWN_CARGO','该票货单不存在',404);
  const row=state.rows.get(id);
  const editions=[];
  for (const report of state.editions.values()) {
    const selected=report.events.find(event=>event.id===row.id);
    if (!selected) continue;
    const {before,after,...facts}=selected;
    editions.push({number:report.number,...facts,was:before.phase,now:after.phase,revision:after.revision});
  }
  const legs=shipment.legs.map(key=>spec.legs.get(key));
  const current=effectiveLeg(spec,row);
  let reverse=null;
  if (row.route) {
    const route=spec.legs.get(row.route.leg);
    const inbound=spec.legs.get(shipment.legs[row.route.inbound.index]);
    const inboundReceipt=editions.find(item=>item.action==='receive' && item.leg===inbound.id);
    const returnReceipt=editions.find(item=>item.action==='receive' && item.leg===row.route.leg);
    reverse={leg:route.id,from:route.from,to:route.to,open:route.open,closes:route.closes,
      inbound:{leg:inbound.id,station:inbound.from,stationTo:inbound.to,
        ...(inboundReceipt ? {number:inboundReceipt.number,at:inboundReceipt.at}: {})},
      ...(returnReceipt ? {received:{number:returnReceipt.number,station:route.to,at:returnReceipt.at}} : {})};
  }
  return {shipment,position:row,trail:editions,globalRevision:state.revision,
    legs:[...legs,...(legs.some(leg=>leg.id===current.id) ? [] : [current])],
    ...(reverse ? {reverse} : {})};
}

export function journal(spec,state,station,limit) {
  requireCargo(!station || spec.stations.has(station),'STATION','站点不存在',404);
  integer(limit,1,100,'凭证件数');
  return [...state.editions.values()].reverse().filter(report=>!station || report.station===station).slice(0,limit)
    .map(({number,revision,station,at,events})=>({number,revision,station,at,count:events.length}));
}
