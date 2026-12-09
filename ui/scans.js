import {actionLabel,minuteText,phaseLabel} from '../journey/labels.js';
import {api,button,label,listTable,node,select} from './dom.js';
import {localStore,readPending,savePending} from './pending.js';

function resultRows(report) {
  const rows=report.events.map(item=>[item.barcode,actionLabel[item.action],
    phaseLabel[item.before.phase]+' → '+phaseLabel[item.after.phase],
    item.route ? item.leg+' → '+item.route : item.leg]);
  if (report.failures?.length) {
    for (const item of report.failures) rows.push([item.barcode,'待核对',item.message,'—']);
  }
  return listTable(['标签','动作','业务结果','航段'],rows);
}

function receipt(view) {
  const piece=node('section','',{id:'completed','data-receipt':view.number});
  piece.append(node('h3','交接已保存 · '+view.number),resultRows(view),
    node('a','下载凭证',{href:'/api/custody/'+view.number+'.csv',download:'',id:'download'}));
  return piece;
}

export function openScans(host,context) {
  const storage=localStore();
  const saved=readPending(storage);
  const station=select('work-station',context.filters.stations);
  if ([...station.options].some(item=>item.value===(saved?.station ?? context.station))) {
    station.value=saved?.station ?? context.station;
  }
  const preload=context.preload;
  const clock=node('input','',{id:'work-minute',type:'number',min:0,max:10080,value:saved?.at ?? 60});
  const stamp=node('span',minuteText(Number(clock.value)),{id:'work-time'});
  const barcode=node('input','',{id:'barcode',maxlength:24,autocomplete:'off',placeholder:'例如 C10001'});
  const action=select('work-action',Object.entries(actionLabel).map(([id,label])=>({id,label})));
  const reason=select('work-reason',[{id:'damage',label:'包装破损'},{id:'document',label:'单据待查'},
    {id:'approved',label:'货主确认退回 · 场务批准'}]);
  const route=select('work-leg',[{id:'',label:'选择批准退回航段'}]);
  const routeField=node('label','批准退回航段');
  routeField.append(route);
  routeField.hidden=true;
  const add=button('加入草稿',addItem,{id:'scan-add'});
  const preview=button('核对交接',review,{id:'preview',class:'primary'});
  const confirm=button('确认整组交接',submit,{id:'confirm',class:'primary'});
  const feedback=node('p','请扫描货件并核对',{id:'scan-status',role:'status'});
  const selection=node('div','',{id:'scanned'});
  const panel=node('div');
  const holder=node('div','',{class:'fields'});
  const controller=new AbortController();
  let lines=saved?.lines ?? [];
  let ready=saved?.pending ?? null;
  let busy=false;
  let ended=false;
  let invalid=false;

  if (preload && !saved) {
    clock.value=preload.at;
    action.value='return';
    const id=preload.line.leg;
    route.append(node('option',id+' · 退至 '+preload.route.inbound.station,{value:id}));
    route.value=id;
    station.value=preload.station;
    lines=[{barcode:preload.line.barcode,action:'return',reason:'approved',leg:id}];
    invalid=false;
    feedback.textContent='已带入退运草稿，原入站依据 '+preload.route.inbound.leg+
      ' 仍保留，请核对后确认';
  }

  function snapshot() {
    return {station:station.value,at:clock.valueAsNumber,lines:structuredClone(lines)};
  }

  function buttons() {
    if (ended) return;
    for (const input of [station,clock,barcode,action,add,route,...selection.querySelectorAll('button')]) {
      input.disabled=busy;
    }
    reason.disabled=busy || !['hold','return'].includes(action.value);
    routeField.hidden=action.value!=='return';
    route.disabled=busy || action.value!=='return';
    preview.disabled=busy || !lines.length || invalid;
    confirm.disabled=busy || !ready || invalid;
  }

  function edit() {
    ready=null;
    const at=clock.valueAsNumber;
    invalid=!Number.isInteger(at) || at<0 || at>10080;
    stamp.textContent=invalid?'请输入有效的分钟数':minuteText(at);
    panel.replaceChildren();
    feedback.textContent='草稿已变动，请重新核对';
    savePending(storage,snapshot(),ready);
    render();
  }

  function render() {
    selection.replaceChildren();
    if (lines.length) {
      selection.append(listTable(['标签','动作','操作'],lines.map((item,index)=>{
        const cell=node('td');
        cell.append(button('移除',()=>{lines.splice(index,1);edit();},{'aria-label':'移除 '+item.barcode}));
        return [item.barcode,actionLabel[item.action],cell];
      })));
    }
    buttons();
  }

  function addItem() {
    const normalized=barcode.value.normalize('NFKC').trim().toUpperCase();
    if (!/^C\d{5}$/.test(normalized)) {
      feedback.textContent='请扫描形如 C10001 的标签';
      return;
    }
    if (lines.length>=16 || lines.some(row=>row.barcode===normalized)) {
      feedback.textContent=lines.length>=16?'同组最多十六票':'该标签已在草稿中';
      return;
    }
    if (action.value==='return') {
      if (!route.value) {
        feedback.textContent='请先选择批准退回的航段';
        return;
      }
      lines.push({barcode:normalized,action:'return',reason:'approved',leg:route.value});
      barcode.value='';
      reason.value='damage';
      edit();
      barcode.focus();
      return;
    }
    const value=action.value==='hold' ? reason.value : action.value==='release' ? 'cleared' : '';
    lines.push({barcode:normalized,action:action.value,reason:value});
    barcode.value='';
    if (action.value==='hold') reason.value='damage';
    edit();
    barcode.focus();
  }

  function explain(view) {
    const result=node('section','',{id:'scan-preview','data-ready':view.ready});
    result.append(resultRows(view));
    panel.replaceChildren(result);
  }

  async function review() {
    busy=true;
    ready=null;
    buttons();
    feedback.textContent='正在核对';
    performance.mark('preview-request');
    try {
      const view=await api('/api/preview',{data:snapshot(),signal:controller.signal});
      if (ended) return;
      explain(view);
      if (view.ready) ready={requestId:'op-'+crypto.randomUUID(),draft:view.draft,proof:view.proof};
      feedback.textContent=view.ready?'已核对，可确认':'有货件暂不能交接';
      savePending(storage,snapshot(),ready);
      performance.mark('preview-ready');
    } catch (error) {
      if (!ended) feedback.textContent=error.message;
    } finally {
      busy=false;
      buttons();
    }
  }

  async function submit() {
    if (!ready) return;
    busy=true;
    buttons();
    feedback.textContent='正在保存整组';
    performance.mark('confirm-request');
    try {
      const view=await api('/api/confirm',{data:ready,signal:controller.signal});
      if (ended) return;
      panel.replaceChildren(receipt(view));
      ready=null;
      lines=[];
      savePending(storage,snapshot(),ready);
      feedback.textContent=view.repeated?'已找回此前保存的凭证':'本组交接已确认';
      render();
      await context.refresh();
      performance.mark('confirm-ready');
    } catch (error) {
      if (ended) return;
      if (error.code==='DRAFT_CHANGED') {
        ready=null;
        explain(error.detail);
        feedback.textContent='货态已有变化，请核对后重新确认';
        savePending(storage,snapshot(),null);
      } else feedback.textContent=error.message;
    } finally {
      busy=false;
      buttons();
    }
  }

  holder.append(label('负责站点',station),label('UTC 业务分钟',clock),stamp);
  host.replaceChildren(holder,label('货件扫码',barcode),label('动作',action),label('暂停或退回原因',reason),
    routeField,add,selection,preview,confirm,feedback,panel);
  station.addEventListener('change',edit);
  clock.addEventListener('input',edit);
  action.addEventListener('change',buttons);
  barcode.addEventListener('keydown',event=>{if (event.key==='Enter') addItem();});
  if (ready) feedback.textContent='已恢复核对请求，可按原编号确认或找回结果';
  render();
  return ()=>{ended=true;controller.abort();};
}
