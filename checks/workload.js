import {strict as assert} from 'node:assert';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {launch} from '../desk/http.js';
import {analyze,analyzeWithReturns,collectTrace,setupTrace} from './resources.js';

export async function browser() {
  return chromium.launch({
    executablePath:process.env.CARGO_CHROMIUM ?? '/ms-playwright/chromium-1194/chrome-linux/chrome',
    headless:true,timeout:15000,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking'],
  });
}

export async function openPage(engine,url,load='desktop',errors=[]) {
  const slow=load==='slow';
  const context=await engine.newContext({
    viewport:slow ? {width:390,height:844}:{width:1280,height:900},
    acceptDownloads:true,serviceWorkers:'block',
  });
  try {
    const page=await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(setupTrace);
    const cdp=await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
    await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:slow?95:15,
      downloadThroughput:slow?115000:700000,uploadThroughput:slow?55000:350000});
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:slow?4:1});
    const response=await page.goto(url,{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    await page.locator('body[data-ready=true]').waitFor();
    return {context,page,cdp,release:await response.headerValue('x-cargo-release')};
  } catch (error) {
    await context.close();
    throw error;
  }
}

export async function openWork(page) {
  if (!(await page.locator('#scan-open').isEnabled())) {
    await page.locator('body[data-ready=true]').waitFor();
  }
  await page.locator('#scan-open').click();
  await page.locator('#side[data-mode="work"]').waitFor();
}

export async function draft(page,lines,{station='cgo',at=60,open=true}={}) {
  if (open) await openWork(page);
  await page.locator('#work-station').selectOption(station);
  await page.locator('#work-minute').fill(String(at));
  for (const row of lines) {
    await page.locator('#work-action').selectOption(row.action);
    if (row.leg) await page.locator('#work-leg').selectOption(row.leg);
    if (row.reason) await page.locator('#work-reason').selectOption(row.reason);
    await page.locator('#barcode').fill(row.barcode);
    await page.locator('#scan-add').click();
  }
}

export async function preview(page,ready=true) {
  const answer=page.waitForResponse(response=>response.url().endsWith('/api/preview'));
  await page.locator('#preview').click();
  const result=await answer;
  assert.equal(result.status(),200);
  await page.locator('#scan-preview[data-ready="'+ready+'"]').waitFor();
  const data=await result.json();
  assert.equal(data.ready,ready);
  return data;
}

export async function confirm(page,code=201) {
  const answer=page.waitForResponse(response=>response.url().endsWith('/api/confirm'));
  await page.locator('#confirm').click();
  const response=await answer;
  assert.equal(response.status(),code);
  const result=await response.json();
  if (response.ok()) await page.locator('#completed[data-receipt="'+result.number+'"]').waitFor();
  else await page.locator('#scan-status').getByText(/货态已有变化/).waitFor();
  return result;
}

async function holdAtLux(page) {
  await draft(page,[{barcode:'C10001',action:'load'}]);
  await preview(page);
  const sent=await confirm(page);
  await page.locator('#queue[data-revision="1"]').waitFor();
  await page.locator('#dismiss').click();
  await draft(page,[{barcode:'C10001',action:'receive'}],{station:'lux',at:600});
  await preview(page);
  const received=await confirm(page);
  await page.locator('#queue[data-revision="2"]').waitFor();
  await page.locator('#dismiss').click();
  await draft(page,[{barcode:'C10001',action:'hold',reason:'damage'}],{station:'lux',at:640});
  await preview(page);
  const paused=await confirm(page);
  await page.locator('#queue[data-revision="3"]').waitFor();
  await page.locator('#dismiss').click();
  return {sent,received,paused};
}

async function returnsCase(engine,directory,load) {
  const work=await mkdtemp(join(tmpdir(),'cargo-return-'));
  const filename=join(work,'custody.json');
  const extra=load==='slow'?90:0;
  const service=await launch(directory,{extra,filename});
  const errors=[];
  const active=[];
  let restored;
  try {
    const ops=await openPage(engine,service.url,load,errors);
    active.push(ops.context);
    await holdAtLux(ops.page);
    await openWork(ops.page);
    await ops.page.locator('#work-station').selectOption({label:'卢森堡货站'});
    await ops.page.locator('#work-minute').fill('640');
    await ops.page.locator('#scan-add').click();
    await ops.page.locator('#dismiss').click();
    const releaseCrew=await openPage(engine,service.url,load,errors);
    active.push(releaseCrew.context);
    await draft(releaseCrew.page,[{barcode:'C10001',action:'release'}],
      {station:'lux',at:660});
    const releaseDraft=await preview(releaseCrew.page);
    assert.equal(releaseDraft.ready,true);
    const clock=performance.now();
    await ops.page.locator('#returns-open').click();
    await ops.page.locator('#side[data-mode="returns"]').waitFor();
    await ops.page.locator('#return-minute').fill('660');
    const refreshed=ops.page.waitForResponse(response=>response.url().includes('/api/returns/'));
    await ops.page.locator('#return-minute').dispatchEvent('input');
    assert.equal((await refreshed).status(),200);
    await ops.page.locator('#returns-body[data-revision="3"]').waitFor();
    await ops.page.locator('[data-return="lot-001"]').waitFor();
    const queueTime=performance.now()-clock;
    const rows=await ops.page.locator('[data-return="lot-001"] table tbody tr').count();
    assert.equal(rows,1);
    assert.match(await ops.page.locator('[data-return="lot-001"]').textContent(),/west-21/);
    await ops.page.locator('[data-return="lot-001"] [data-route="return-18"]').click();
    await ops.page.locator('#return-draft').click();
    await ops.page.locator('#side[data-mode="work"]').waitFor();
    assert.equal(await ops.page.locator('#work-leg').inputValue(),'return-18');
    await ops.page.waitForFunction(()=>performance.getEntriesByName('returns-ready').length>=1);
    const carried=await preview(ops.page);
    assert.equal(carried.events[0].action,'return');
    const returned=await confirm(ops.page);
    await ops.page.waitForFunction(()=>performance.getEntriesByName('confirm-ready').length>=1);
    await ops.page.waitForFunction(()=>performance.getEntriesByName('returns-ready').length>=1);
    assert.equal(returned.events[0].after.phase,'returning');
    await ops.page.locator('#queue[data-revision="4"]').waitFor();
    await ops.page.locator('#dismiss').click();
    const stale=await confirm(releaseCrew.page,409);
    assert.equal(stale.detail.failures[0].code,'PHASE');
    assert.match(await releaseCrew.page.locator('#scan-preview').textContent(),/C10001/);
    await releaseCrew.page.locator('#dismiss').click();
    await draft(ops.page,[{barcode:'C10001',action:'load'}],{station:'lux',at:700});
    await preview(ops.page);
    const outbound=await confirm(ops.page);
    await ops.page.locator('#queue[data-revision="5"]').waitFor();
    await ops.page.locator('#dismiss').click();
    await draft(ops.page,[{barcode:'C10001',action:'receive'}],{station:'cgo',at:1400});
    await preview(ops.page);
    const arrived=await confirm(ops.page);
    await ops.page.locator('#queue[data-revision="6"]').waitFor();
    await ops.page.waitForFunction(()=>performance.getEntriesByName('confirm-ready').length>=2);
    await ops.page.locator('#dismiss').click();
    await ops.page.locator('[data-cargo="lot-001"] [data-detail="lot-001"]').click();
    await ops.page.locator('#detail-current[data-phase=finished]').waitFor();
    assert.equal(await ops.page.locator('#detail-current').getAttribute('data-inbound'),'west-21');
    assert.equal(await ops.page.locator('#detail-current').getAttribute('data-return'),'return-18');
    assert.match(await ops.page.locator('#detail-current').textContent(),/郑州货站/);
    assert.equal(await ops.page.locator('#detail-hold').count(),0);
    assert.match(await ops.page.locator('#detail-reverse').textContent(),/退运依据/);
    await ops.page.locator('#dismiss').click();
    await ops.page.locator('#records-open').click();
    await ops.page.locator('[data-evidence="'+returned.number+'"]').click();
    await ops.page.locator('#evidence-result[data-receipt="'+returned.number+'"]').waitFor();
    assert.match(await ops.page.locator('#evidence-result').textContent(),/C10001.*批准退回/);
    const evidence=analyzeWithReturns(await ops.page.evaluate(collectTrace),service.manifest);
    restored=await launch(directory,{filename,extra});
    const history=await (await fetch(restored.url+'/api/custody/'+arrived.number)).json();
    assert.equal(history.events[0].after.phase,'finished');
    const record=await (await fetch(restored.url+'/api/cargo/lot-001')).json();
    assert.equal(record.reverse.inbound.leg,'west-21');
    assert.equal(record.reverse.leg,'return-18');
    assert.equal(record.reverse.received.at,1400);
    const ledger=await (await fetch(restored.url+'/api/balance?station=cgo&first=0&last=1440')).json();
    assert.equal(ledger.activity.find(row=>row.id==='receive').tickets,1);
    const lux=await (await fetch(restored.url+'/api/balance?station=lux&first=0&last=1440')).json();
    assert.equal(lux.activity.find(row=>row.id==='return').tickets,1);
    assert.equal(lux.activity.find(row=>row.id==='hold').tickets,1);
    const staleAfterRestore=await fetch(restored.url+'/api/custody/'+releaseDraft.proof);
    assert.equal(staleAfterRestore.status,400);
    assert.equal((await staleAfterRestore.json()).code,'INPUT');
    assert.deepEqual(errors,[]);
    return {load,mode:service.manifest.mode,browser:engine.version(),rows:extra+7,evidence,case:'return',
      queueTime,carried:carried.events.length,confirmed:[returned.number,outbound.number,arrived.number],
      api:service.traffic.filter(row=>row.path.startsWith('/api/')),recovered:history.number,
      result:{returnRoutes:rows,staleCode:stale.detail.failures[0].code,
        returnPhase:returned.events[0].after.phase,finish:history.events[0].after.phase,returnsQueueMs:queueTime}};
  } finally {
    for (const context of active) await context.close();
    await restored?.close();
    await service.close();
    await rm(work,{recursive:true,force:true});
  }
}

export async function exercise(engine,directory,load) {
  const work=await mkdtemp(join(tmpdir(),'cargo-browser-'));
  const filename=join(work,'custody.json');
  const extra=load==='slow'?90:0;
  const service=await launch(directory,{extra,filename});
  const errors=[];
  const active=[];
  let restored;
  try {
    const receiver=await openPage(engine,service.url,load,errors);
    active.push(receiver.context);
    assert.equal(receiver.release,service.manifest.id);
    const {page}=receiver;
    assert.equal(await page.locator('[data-cargo]').count(),extra+7);
    await page.locator('[data-detail="lot-001"]').click();
    await page.locator('#detail-current[data-phase=waiting]').waitFor();
    await page.locator('#dismiss').click();
    const competitor=await openPage(engine,service.url,load,errors);
    active.push(competitor.context);
    await draft(competitor.page,[{barcode:'C10001',action:'load'}]);
    await preview(competitor.page);
    await draft(page,[{barcode:'C10001',action:'load'},{barcode:'C10002',action:'load'}]);
    const whole=await preview(page);
    assert.equal(whole.events.length,2);
    await confirm(page);
    await page.locator('#queue[data-revision="1"]').waitFor();
    await page.waitForFunction(()=>performance.getEntriesByName('confirm-ready').length===1);
    const rejected=await confirm(competitor.page,409);
    assert.equal(rejected.detail.failures[0].code,'PHASE');
    const link=page.waitForEvent('download');
    await page.locator('#download').click();
    const file=await link;
    assert.equal(file.suggestedFilename(),'handoff-1.csv');
    const csv=await readFile(await file.path(),'utf8');
    assert.match(csv,/C10001/);
    assert.match(csv,/C10002/);
    await page.locator('#dismiss').click();
    await page.locator('#records-open').click();
    await page.locator('[data-evidence="handoff-1"]').click();
    await page.locator('#evidence-result[data-receipt="handoff-1"]').waitFor();
    assert.match(await page.locator('#evidence-result').textContent(),/C10001.*C10002/);
    const evidence=analyze(await page.evaluate(collectTrace),service.manifest);
    restored=await launch(directory,{filename,extra});
    const reloaded=await fetch(restored.url+'/api/custody/handoff-1');
    assert.equal(reloaded.status,200);
    const history=await reloaded.json();
    assert.equal(history.events[0].after.phase,'airborne');
    assert.equal(history.events.length,2);
    assert.deepEqual(errors,[]);
    return {load,mode:service.manifest.mode,browser:engine.version(),rows:extra+7,evidence,
      api:service.traffic.filter(row=>row.path.startsWith('/api/')),recovered:history.number,
      result:{confirmed:2,laterRejected:rejected.code,downloaded:csv.includes('C10002')}};
  } finally {
    for (const context of active) await context.close();
    await restored?.close();
    await service.close();
    await rm(work,{recursive:true,force:true});
  }
}

export async function exerciseReturns(engine,directory,load) {
  return returnsCase(engine,directory,load);
}
