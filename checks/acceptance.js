import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {assemble} from '../delivery/build.js';
import {browser,exercise,exerciseReturns} from './workload.js';
import {compare} from './compare.js';

export async function verify(directory) {
  const manifests=[];
  const profiles=[];
  const returns=[];
  await mkdir(directory,{recursive:true});
  const chromium=await browser();
  try {
    for (const mode of ['full','split']) {
      const output=join(directory,mode);
      manifests.push(await assemble(output,mode));
      for (const load of ['desktop','slow']) profiles.push(await exercise(chromium,output,load));
    }
    for (const mode of ['full','split']) {
      for (const load of ['desktop','slow']) returns.push(await exerciseReturns(chromium,join(directory,mode),load));
    }
  } finally {
    await chromium.close();
  }
  const result={manifests,profiles,returns};
  const filename=join(directory,'browser.json');
  await writeFile(filename,JSON.stringify(result,null,2)+'\n');
  const comparisons=compare(manifests,profiles);
  for (const row of returns) {
    if (row.result.staleCode!=='PHASE' || row.result.returnPhase!=='returning' ||
      row.result.finish!=='finished' || row.result.returnRoutes!==1 || row.queueTime>12000) {
      throw new Error('退运工况未满足唯一生效路径：'+row.load+'/'+row.mode);
    }
    if (row.evidence.phases.some(item=>item.name==='returns' && !row.evidence.phases.some(
      other=>other.name==='confirm')) ) throw new Error('退运阶段缺少确认时序：'+row.load);
  }
  result.comparisons=comparisons;
  await writeFile(filename,JSON.stringify(result,null,2)+'\n');
  for (const item of manifests) console.log(item.mode+' 首屏脚本 gzip '+item.initialGzip+' B');
  for (const row of comparisons) console.log(
    row.load+' · '+row.rows+' 票 · 实际首屏 '+row.baselineBytes+' → '+row.splitBytes+' B · 拆包队列 '+
    row.queueMs.toFixed(1)+' ms · 交接确认 '+row.confirmMs.toFixed(1)+' ms · CLS '+row.firstLayoutShift.toFixed(3));
  for (const row of returns) console.log(
    row.mode+'/'+row.load+' · 退运核对 '+row.queueTime.toFixed(1)+' ms · 旧稿 '+row.result.staleCode+
    ' · 退回 '+row.result.returnPhase+' → '+row.result.finish+' · 恢复 '+row.recovered);
  console.log('重复竞争、双货件正式交接、出站凭证下载及重启恢复通过。证据 '+filename);
  return result;
}
