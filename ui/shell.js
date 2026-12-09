const view=`<main>
  <header class="mast">
    <div><p class="brand">货运运营 / 双枢纽</p><h1>货运交接台</h1></div>
    <div class="actions"><button id="scan-open" class="primary" type="button">办理交接</button>
      <button id="returns-open" type="button">退运核对</button>
      <button id="records-open" type="button">交接凭证</button></div>
  </header>
  <section class="controls" aria-label="查询货件">
    <form id="filters">
      <label>标签或货单<input id="term" type="search" maxlength="60" placeholder="例如 C10001"></label>
      <label>负责站点<select id="station"></select></label>
      <label>货态<select id="phase"></select></label>
      <label>货类<select id="kind"></select></label>
      <button type="submit">查询</button>
    </form>
    <p id="queue-status" role="status">正在读取清单</p>
  </section>
  <div class="cards" id="queue" aria-label="货件队列"></div>
  <dialog id="side" aria-labelledby="panel-title"></dialog>
</main>`;

export function shell(manifest) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>货运交接台</title>'+
    '<link rel="stylesheet" href="/assets/'+manifest.css+'"></head><body>'+view+
    '<script type="module" src="/assets/'+manifest.entry+'"></script></body></html>';
}
