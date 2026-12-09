import {kindLabel,minuteText,phaseLabel} from '../journey/labels.js';
import {api,button,label,listTable,node} from './dom.js';

function stationName(stations,id) {
  return stations.find(item=>item.id===id)?.label ?? id;
}

function pick(view,route) {
  const chosen=node('section','',{id:'return-approval','data-route':route.id});
  chosen.append(node('h3','已选定退回航段 '+route.id),
    node('p','暂停货件 '+view.barcode+' 按场务批准的退回路线；原入站依据 '+
      stationName(view.stations,view.inbound.station)+'（'+view.inbound.leg+'）保留可查。'),
    button('带入交接草稿',()=>view.draft({barcode:view.barcode,leg:route.id},
      {station:view.station,at:view.at}),{id:'return-draft'}));
  view.host.replaceChildren(chosen);
}

function routeTable(view) {
  const body=view.routes.map(route=>{
    const cell=node('td');
    const choose=button('按此航段退回',()=>pick(view,route),{'data-route':route.id});
    if (!route.handoff) choose.disabled=true;
    cell.append(choose);
    return [route.id,stationName(view.stations,route.from)+' → '+
      stationName(view.stations,route.to),minuteText(route.open)+' 至 '+minuteText(route.closes),
      route.handoff?'窗口内可交接':'该时刻不可交接',cell];
  });
  return listTable(['退回航段','方向','办理窗口','资格','操作'],body);
}

export async function openReturns(host,context) {
  const at=context.at ?? 60;
  const clock=node('input','',{id:'return-minute',type:'number',min:0,max:10080,value:at});
  const stamp=node('span',minuteText(at),{id:'return-time'});
  const body=node('div','',{id:'returns-body'});
  const limit=node('p','只列出适合该票货件、且在该时刻能实际交接的退回路线。',{id:'return-note'});
  host.replaceChildren(node('label','退运核对时刻'),clock,stamp,body,limit);
  let request=null;
  let timer;

  function draft(line,scene) {
    context.draftReturn(line,scene);
  }

  async function load() {
    request?.abort();
    const turn=request=new AbortController();
    const minute=clock.valueAsNumber;
    stamp.textContent=Number.isInteger(minute) ? minuteText(minute) : '请输入有效的分钟数';
    if (!Number.isInteger(minute)) return;
    body.replaceChildren(node('p','正在读取暂停货件',{role:'status'}));
    delete body.dataset.revision;
    try {
      const queue=await api('/api/queue?phase=held&station='+encodeURIComponent(context.station ?? ''),
        {signal:turn.signal});
      const held=queue.rows;
      if (turn.signal.aborted) return;
      if (!held.length) {
        body.replaceChildren(node('p','该站当前没有暂缓续程的货件',{role:'status'}));
        body.dataset.revision=queue.revision;
        performance.mark('returns-data-ready');
        return;
      }
      const stampAt=minute;
      const views=await Promise.all(held.map(row=>
        api('/api/returns/'+encodeURIComponent(row.barcode)+'?at='+stampAt,{signal:turn.signal})));
      if (turn.signal.aborted) return;
      const cards=views.map(view=>{
        const card=node('section','',{'data-return':view.id});
        card.append(node('h3',view.shipment.title+' · '+view.barcode),
          node('p','暂停起于 '+minuteText(view.inbound.heldSince)+' · 原入站依据 '+
            stationName(context.filters.stations,view.inbound.station)+'（'+view.inbound.leg+'） · '+
            kindLabel[view.shipment.kind]+' · '+phaseLabel[view.phase]),
          routeTable({...view,stations:context.filters.stations,
            host:card,at:stampAt,draft:line=>draft(line,{station:view.station,at:stampAt})}));
        return card;
      });
      body.replaceChildren(...cards);
      body.dataset.revision=queue.revision;
      performance.mark('returns-data-ready');
    } catch (error) {
      if (!turn.signal.aborted) body.replaceChildren(node('p',error.message,{role:'alert'}));
    }
  }

  clock.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(load,220);});
  await load();
  return ()=>{request?.abort();clearTimeout(timer);};
}
