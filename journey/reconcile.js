import {integer,minute,requireCargo} from './schema.js';
import {effectiveLeg} from './handoff.js';

function tally(map,key,quantity) {
  const found=map.get(key) ?? {id:key,tickets:0,pieces:0};
  found.tickets++;
  found.pieces+=quantity;
  map.set(key,found);
}

function order(map) {
  return [...map.values()].sort((a,b)=>a.id.localeCompare(b.id));
}

export function stationBalance(spec,state,{station,first,last,limit=80}) {
  requireCargo(spec.stations.has(station),'STATION','未登记的站点',404);
  minute(first);
  integer(last,first,10080,'截止分钟');
  integer(limit,1,200,'站点明细上限');
  const moves=new Map();
  const records=[];
  for (const edition of state.editions.values()) {
    if (edition.station!==station || edition.at<first || edition.at>last) continue;
    let pieces=0;
    for (const event of edition.events) {
      const shipment=spec.shipments.get(event.id);
      tally(moves,event.action,shipment.pieces);
      pieces+=shipment.pieces;
    }
    records.push({number:edition.number,at:edition.at,tickets:edition.events.length,pieces});
  }
  const current=new Map();
  const overdue=new Map();
  const held=[];
  for (const row of state.rows.values()) {
    const leg=effectiveLeg(spec,row);
    const cargo=spec.shipments.get(row.id);
    if (row.phase==='finished') continue;
    if (row.phase==='airborne' ? leg.to!==station : row.custodian!==station) continue;
    tally(current,row.phase,cargo.pieces);
    const deadline=row.phase==='airborne'?leg.lastReceive:leg.closes;
    if (deadline<last) tally(overdue,row.phase,cargo.pieces);
    if (row.phase==='held') held.push({id:row.id,barcode:cargo.barcode,reason:row.held.reason,
      since:row.held.at,pieces:cargo.pieces,leg:leg.id});
  }
  records.sort((a,b)=>b.at-a.at || b.number.localeCompare(a.number,undefined,{numeric:true}));
  held.sort((a,b)=>a.since-b.since || a.id.localeCompare(b.id));
  return {
    station,first,last,revision:state.revision,
    current:order(current),overdue:order(overdue),activity:order(moves),
    receiptCount:records.length,receipts:records.slice(0,limit),
    heldCount:held.length,held:held.slice(0,limit),
  };
}
