import {CargoError,draftOf,proof,requireCargo} from './schema.js';

export function initialCargo(spec) {
  return new Map([...spec.shipments].map(([id,row])=>[id,{
    id,index:0,phase:'waiting',custodian:spec.legs.get(row.legs[0]).from,
    revision:0,at:null,held:null,
  }]));
}

export function effectiveLeg(spec,row) {
  if (row.route) return row.route;
  return spec.legs.get(spec.shipments.get(row.id).legs[row.index]);
}

function exactStation(station,desired) {
  requireCargo(station===desired,'OTHER_STATION','需要在下一负责站点办理',409,{required:desired});
}

function inWindow(at,first,last) {
  requireCargo(at>=first && at<=last,'WINDOW','超出该段办理时间',409,{first,last});
}

function reverseRoute(spec,row,work,line) {
  const {station,at}=work;
  const route=spec.legs.get(line.leg);
  const shipment=spec.shipments.get(row.id);
  const inbound=shipment.legs[row.index-1];
  requireCargo(inbound && row.index>0,'RETURN_ROUTE','该货件没有可以退回的原入站依据',409);
  const prior=spec.legs.get(inbound);
  requireCargo(route && route.from===station && route.to===prior.from &&
    route.kinds.includes(shipment.kind),'RETURN_ROUTE','没有适合该货件与原入站方向的退回航段',
    409,{required:prior.from,kind:shipment.kind});
  return {...route,leg:route.id,inbound:{leg:inbound,index:row.index-1,station:prior.from}};
}

export function advance(spec,row,work,line) {
  const {station,at}=work;
  const {action,reason}=line;
  const leg=effectiveLeg(spec,row);
  requireCargo(row.at===null || at>=row.at,'PAST_ACTION','不能早于上一交接时刻',409);
  const next={...row,revision:row.revision+1,at};
  if (action==='load') {
    requireCargo(row.phase==='waiting' || row.phase==='arrived' || row.phase==='returning',
      'PHASE','货件当前不可装机',409);
    exactStation(station,leg.from);
    inWindow(at,leg.open,leg.closes);
    return {...next,phase:'airborne',custodian:leg.id};
  }
  if (action==='receive') {
    requireCargo(row.phase==='airborne','PHASE','只有已交运货件可接收',409);
    exactStation(station,leg.to);
    inWindow(at,leg.arrival,leg.lastReceive);
    if (row.route) return {...next,phase:'finished',custodian:station};
    const further=spec.shipments.get(row.id).legs.length>row.index+1;
    return {...next,phase:further?'arrived':'finished',custodian:station,index:row.index+Number(further)};
  }
  if (action==='hold') {
    requireCargo(['waiting','arrived'].includes(row.phase),'PHASE','该货件不能在当前状态暂停',409);
    exactStation(station,row.custodian);
    return {...next,phase:'held',held:{from:row.phase,reason,at}};
  }
  if (action==='return') {
    requireCargo(row.phase==='held','PHASE','只有暂停中的货件可以按批准退回',409);
    requireCargo(reason==='approved','RETURN_REASON','退回需要货主确认并经场务批准',409);
    exactStation(station,row.custodian);
    const route=reverseRoute(spec,row,work,line);
    inWindow(at,route.open,route.closes);
    return {...next,phase:'returning',held:null,route};
  }
  requireCargo(row.phase==='held','PHASE',row.phase==='returning' ?
    '货件已按批准退回，原普通解封草稿不可继续' : '该货件没有待解除的暂停',409);
  exactStation(station,row.custodian);
  return {...next,phase:row.held.from,held:null};
}

function assessOne(spec,current,work,line,seen) {
  const key=spec.scans.get(line.barcode);
  requireCargo(key,'UNKNOWN_LABEL','找不到该扫码标签',404);
  const row=current.get(key);
  requireCargo(!seen.has(key),'DUPLICATE_DRAFT','同一货件在本组重复扫描',409);
  seen.add(key);
  const next=advance(spec,row,work,line);
  return {
    id:key,barcode:line.barcode,action:line.action,reason:line.reason,...(line.leg ? {route:line.leg}: {}),
    station:work.station,leg:effectiveLeg(spec,row).id,at:work.at,before:row,after:next,
  };
}

export function inspectDraft(spec,current,input) {
  const draft=draftOf(input);
  requireCargo(spec.stations.has(draft.station),'STATION','站点不存在',404);
  const seen=new Set();
  const events=[];
  const failures=[];
  for (const [index,line] of draft.lines.entries()) {
    try {
      events.push(assessOne(spec,current,draft,line,seen));
    } catch (error) {
      if (!(error instanceof CargoError)) throw error;
      failures.push({index,barcode:line.barcode,code:error.code,message:error.message,
        ...(error.detail ? {detail:error.detail}: {})});
    }
  }
  const ready=failures.length===0;
  return {draft,events,failures,ready,proof:ready ? proof({station:draft.station,events}):null};
}
