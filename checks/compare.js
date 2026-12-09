import {strict as assert} from 'node:assert';

function network(profile) {
  return [...profile.api].filter(row=>row.status>0).map(row=>{
    if (!row.bytes) throw new Error('API 响应缺少实际长度：'+row.path);
    return [row.method,row.path,row.status,row.bytes].join(':');
  }).sort();
}

function stages(profile) {
  return Object.fromEntries(profile.evidence.phases.map(row=>[row.name,row]));
}

export function compare(manifests,profiles) {
  const full=manifests.find(row=>row.mode==='full');
  const split=manifests.find(row=>row.mode==='split');
  if (!full || !split || split.initialGzip>=full.initialGzip*.78 || split.initialGzip>7000) {
    throw new Error('首屏脚本超出发布预算');
  }
  const output=[];
  for (const load of ['desktop','slow']) {
    const base=profiles.find(row=>row.load===load && row.mode==='full');
    const next=profiles.find(row=>row.load===load && row.mode==='split');
    assert.equal(base.browser,next.browser);
    assert.equal(base.rows,next.rows);
    assert.deepEqual(base.result,next.result);
    assert.deepEqual(network(base),network(next));
    const prior=stages(base);
    const actual=stages(next);
    if (actual.queue.transferred>=prior.queue.transferred || actual.queue.elapsed>6500 ||
      actual.confirm.elapsed>5000 || actual.queue.blocking>1500 || next.evidence.firstShift>0.25) {
      throw new Error('浏览器时序、载荷或稳定性超出预算：'+load);
    }
    output.push({load,rows:next.rows,baselineBytes:prior.queue.transferred,
      splitBytes:actual.queue.transferred,queueMs:actual.queue.elapsed,
      deskMs:actual.desk.elapsed,confirmMs:actual.confirm.elapsed,
      blockingMs:actual.queue.blocking,firstLayoutShift:next.evidence.firstShift});
  }
  return output;
}
