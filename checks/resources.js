export function setupTrace() {
  performance.setResourceTimingBufferSize(1600);
  window.taskSamples=[];
  window.layoutSamples=[];
  new PerformanceObserver(list=>{
    for (const entry of list.getEntries()) window.taskSamples.push({at:entry.startTime,ms:entry.duration});
  }).observe({type:'longtask',buffered:true});
  new PerformanceObserver(list=>{
    for (const entry of list.getEntries()) {
      if (!entry.hadRecentInput) window.layoutSamples.push({at:entry.startTime,value:entry.value});
    }
  }).observe({type:'layout-shift',buffered:true});
}

export function collectTrace() {
  const log=performance.getEntriesByType('mark').map(mark=>({name:mark.name,at:mark.startTime}));
  return {
    html:performance.getEntriesByType('navigation')[0].transferSize,
    marks:log.reduce((found,mark)=>found[mark.name]===undefined ? {...found,[mark.name]:mark.at}:found,{}),
    markLog:log,
    resources:performance.getEntriesByType('resource').map(entry=>({
      path:new URL(entry.name).pathname,at:entry.startTime,end:entry.responseEnd,
      bytes:entry.transferSize,encoded:entry.encodedBodySize,decoded:entry.decodedBodySize,
    })),
    tasks:window.taskSamples,
    shifts:window.layoutSamples,
  };
}

function phase(trace,manifest,[name,first,last]) {
  const start=first===null ? 0 : trace.marks[first];
  const end=trace.marks[last];
  if (!Number.isFinite(start) || !Number.isFinite(end) || end<start) throw new Error('缺少阶段标记：'+name);
  const related=trace.resources.filter(item=>item.at>=start && item.at<=end);
  for (const row of related) {
    if (!row.path.startsWith('/assets/')) continue;
    const file=row.path.slice(8);
    if (manifest.assets[file]?.bytes!==row.decoded || row.bytes<=0 || row.end<row.at) {
      throw new Error('浏览器资源测量与发布不一致：'+file);
    }
  }
  return {name,start,end,elapsed:end-start,
    transferred:(first===null ? trace.html : 0)+related.reduce((sum,row)=>sum+row.bytes,0),
    files:related.filter(item=>item.path.startsWith('/assets/')).map(item=>item.path.slice(8)),
    requests:related.filter(item=>item.path.startsWith('/api/')),
    blocking:trace.tasks.filter(task=>task.at>=start && task.at<=end)
      .reduce((sum,task)=>sum+Math.max(0,task.ms-50),0),
  };
}

export function analyze(trace,manifest) {
  const phases=[
    ['queue',null,'queue-ready'],['cargo','detail-request','cargo-data-ready'],
    ['desk','work-request','work-ready'],['preview','preview-request','preview-ready'],
    ['confirm','confirm-request','confirm-ready'],['history','records-request','log-data-ready'],
  ].map(input=>phase(trace,manifest,input));
  const home=phases[0];
  const actual=home.files.filter(file=>file.endsWith('.js')).sort();
  if (JSON.stringify(actual)!==JSON.stringify([...manifest.initial].sort())) {
    throw new Error('首页资源闭包不符合发布清单');
  }
  const firstShift=trace.shifts.filter(item=>item.at<=home.end).reduce((sum,item)=>sum+item.value,0);
  const needed={
    cargo:'/api/cargo/lot-001',preview:'/api/preview',confirm:'/api/confirm',history:'/api/custody',
  };
  for (const stage of phases) {
    if (needed[stage.name] && !stage.requests.some(item=>item.path===needed[stage.name] && item.decoded>0)) {
      throw new Error('缺少真实业务请求：'+needed[stage.name]);
    }
  }
  if (manifest.mode==='split') {
    for (const [name,module] of [['cargo','evidence.js'],['desk','scans.js']]) {
      const stage=phases.find(phase=>phase.name===name);
      if (!stage.files.some(file=>manifest.assets[file].modules.includes(module))) {
        throw new Error('功能脚本未按需加载：'+name);
      }
    }
  }
  return {phases,firstShift,tasks:trace.tasks,resources:trace.resources,marks:trace.marks};
}

export function analyzeWithReturns(trace,manifest) {
  const core=analyze(trace,manifest);
  const mark=trace.marks['returns-ready'];
  const start=trace.marks['returns-request'];
  if (!Number.isFinite(start) || !Number.isFinite(mark)) throw new Error('缺少阶段标记：returns');
  const related=trace.resources.filter(item=>item.at>=start && item.at<=mark);
  const stage={name:'returns',start,end:mark,elapsed:mark-start,
    transferred:related.reduce((sum,row)=>sum+row.bytes,0),
    files:related.filter(item=>item.path.startsWith('/assets/')).map(item=>item.path.slice(8)),
    requests:related.filter(item=>item.path.startsWith('/api/')),
    blocking:trace.tasks.filter(task=>task.at>=start && task.at<=mark)
      .reduce((sum,task)=>sum+Math.max(0,task.ms-50),0)};
  if (!stage.requests.some(item=>item.path.startsWith('/api/returns/') && item.decoded>0)) {
    throw new Error('缺少真实业务请求：/api/returns');
  }
  if (manifest.mode==='split' && !stage.files.some(file=>manifest.assets[file].modules.includes('returns.js'))) {
    throw new Error('功能脚本未按需加载：returns');
  }
  return {...core,phases:[...core.phases,stage]};
}
