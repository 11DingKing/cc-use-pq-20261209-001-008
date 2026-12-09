import {actionLabel,kindLabel,minuteText,phaseLabel} from '../journey/labels.js';
import {api,button,label,listTable,node,select} from './dom.js';

function stationName(stations,id) {
  return stations.find(item=>item.id===id)?.label ?? id;
}

function showCargo(host,record,stations) {
  const {shipment,position,trail,legs,reverse}=record;
  const status=node('p',phaseLabel[position.phase]+' · '+stationName(stations,position.custodian),
    {id:'detail-current','data-phase':position.phase,
      ...(reverse ? {'data-inbound':reverse.inbound.leg,'data-return':reverse.leg}: {})});
  if (position.held) {
    status.append(node('span',' · 暂停 '+minuteText(position.held.at)+' 起',
      {id:'detail-hold','data-reason':position.held.reason}));
  }
  if (position.route) {
    status.append(node('span',' · 待退回 '+stationName(stations,reverse.to)+'（'+reverse.leg+'）',
      {id:'detail-route'}));
  }
  const path=listTable(['航段','发到站','接收窗口'],legs.map(leg=>[
    leg.id,stationName(stations,leg.from)+' → '+stationName(stations,leg.to),
    minuteText(leg.arrival)+' 至 '+minuteText(leg.lastReceive),
  ]));
  const facts=[];
  if (reverse) {
    facts.push(node('h3','退运依据',{id:'detail-reverse'}));
    facts.push(listTable(['项目','依据','实际办理'], [
      ['原入站',reverse.inbound.leg+' · '+stationName(stations,reverse.inbound.station)+' → '+
        stationName(stations,reverse.inbound.stationTo),
        reverse.inbound.number ? reverse.inbound.number+' · '+minuteText(reverse.inbound.at):'—'],
      ['退回航段',reverse.leg+' · '+stationName(stations,reverse.from)+' → '+
        stationName(stations,reverse.to),
        reverse.received ? reverse.received.number+' · '+minuteText(reverse.received.at):'待退回接收'],
    ]));
  }
  const rows=trail.map(item=>[item.number,actionLabel[item.action],
    phaseLabel[item.now],minuteText(item.at),item.reason || '—']);
  host.replaceChildren(node('h3',shipment.title),
    node('p',shipment.barcode+' · '+kindLabel[shipment.kind]+' · '+shipment.pieces+' 箱 · '+shipment.ref),
    status,path,...facts,node('h3','已确认流转'),rows.length ? listTable(['凭证','动作','阶段','时刻','原因'],rows) :
      node('p','暂无已确认交接'));
}

export function openDetail(host,{id,filters}) {
  const controller=new AbortController();
  host.replaceChildren(node('p','正在查询货件',{role:'status'}));
  api('/api/cargo/'+encodeURIComponent(id),{signal:controller.signal}).then(view=>{
    if (controller.signal.aborted) return;
    showCargo(host,view,filters.stations);
    performance.mark('cargo-data-ready');
  }).catch(error=>{
    if (!controller.signal.aborted) host.replaceChildren(node('p',error.message,{role:'alert'}));
  });
  return ()=>controller.abort();
}

export function openRecords(host,{station,filters}) {
  const listController=new AbortController();
  const first=node('p','正在读取凭证',{role:'status'});
  const panel=node('section','',{id:'evidence-result'});
  const recent=node('div');
  const balances=node('section','',{id:'station-balance'});
  const choice=select('balance-station',filters.stations);
  if (station) choice.value=station;
  const start=node('input','',{id:'balance-first',type:'number',min:0,max:10080,value:0});
  const end=node('input','',{id:'balance-last',type:'number',min:0,max:10080,value:1440});
  const run=button('核对站点台账',balance,{id:'balance'});
  const field=node('div','',{class:'fields'});
  field.append(label('站点',choice),label('起始分钟',start),label('截止分钟',end),run);
  let request;
  let balanceRequest;
  host.replaceChildren(first,recent,panel,node('h3','站点班次台账'),field,balances);

  async function balance() {
    balanceRequest?.abort();
    const controller=balanceRequest=new AbortController();
    const args=new URLSearchParams({station:choice.value,first:start.value,last:end.value});
    balances.replaceChildren(node('p','正在核对台账'));
    try {
      const view=await api('/api/balance?'+args,{signal:controller.signal});
      if (controller.signal.aborted) return;
      const shifts=view.activity.map(row=>[actionLabel[row.id],row.tickets,row.pieces]);
      const unclosed=view.overdue.map(row=>[phaseLabel[row.id],row.tickets,row.pieces]);
      const exceptions=view.held.map(row=>[row.barcode,row.reason,minuteText(row.since),row.leg]);
      balances.replaceChildren(node('p','台账版本 '+view.revision+' · 本区间正式凭证 '+view.receiptCount+' 份'),
        listTable(['班次动作','票次','箱次'],shifts),
        listTable(['当前逾期货态','票数','箱数'],unclosed),
        listTable(['暂停标签','原因','暂停开始','航段'],exceptions));
      balances.dataset.revision=view.revision;
    } catch (error) {
      if (!controller.signal.aborted) balances.replaceChildren(node('p',error.message,{role:'alert'}));
    }
  }
  async function open(number) {
    request?.abort();
    const controller=request=new AbortController();
    panel.replaceChildren(node('p','正在读取明细'));
    try {
      const selected=await api('/api/custody/'+number,{signal:controller.signal});
      if (controller.signal.aborted) return;
      panel.replaceChildren(node('h3',selected.number),listTable(['标签','动作','结束阶段','责任方'],
        selected.events.map(row=>[row.barcode,actionLabel[row.action],phaseLabel[row.after.phase],
          stationName(filters.stations,row.after.custodian)])),
        node('a','下载凭证',{href:'/api/custody/'+number+'.csv',download:''}));
      panel.dataset.receipt=number;
    } catch (error) {
      if (!controller.signal.aborted) panel.replaceChildren(node('p',error.message,{role:'alert'}));
    }
  }
  api('/api/custody?station='+encodeURIComponent(station),{signal:listController.signal}).then(items=>{
    if (listController.signal.aborted) return;
    first.textContent=items.length?'近 '+items.length+' 份凭证':'该站暂无凭证';
    recent.replaceChildren(...items.map(item=>button(item.number+' · '+item.count+' 票',()=>open(item.number),
      {'data-evidence':item.number})));
    performance.mark('log-data-ready');
  }).catch(error=>{
    if (!listController.signal.aborted) first.textContent=error.message;
  });
  return ()=>{listController.abort();request?.abort();balanceRequest?.abort();};
}
