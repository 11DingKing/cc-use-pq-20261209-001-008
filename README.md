# 双枢纽货运交接台

值班班组可查询在途及待交接货件，按货站和标签组成交接草稿，核对航段、办理窗口和货件状态。确认时如果同票由另一班组先处理，页面保留草稿并显示本次变化，整组等待重新确认。成功后可以复查明细、下载交接凭证和按班次复核台账。站点、货件、航段、时刻及业务规则均为本地合成样本。

## 启动与验证

在 Node.js 22.23.4 的锁定运行环境中执行 `npm test`、`npm run build`，再用 `npm start` 打开本机地址 `http://127.0.0.1:4173`。可用 `PORT` 和 `CARGO_ARCHIVE` 指定端口与档案文件。演示采用本机单服务进程管理一份档案；恢复时重放已提交的交接组。

`npm run acceptance` 用 Chromium 比较合包和拆包。两种发布都执行普通桌面及窄屏慢网工况，记录资源时序、实际字节、主线程阻塞和布局稳定性，并验证两班组争用、整组确认、下载和重启恢复。明细输出到 `observations/browser.json`。可用 `CARGO_CHROMIUM` 指向已安装的固定 Chromium。

## 业务规则

- UTC 业务分钟从合成运营周期第 1 日 00:00 UTC 起算。标签形如 `C10001`。发出站可在航段截收前装机；接收站可以在到站窗口内接收。接收完成后进入下一段或结清。
- 实物破损或单据不明时能暂停尚未发出的货，复核通过后可以解除。暂停以有效交接记录为准，不能在班组草稿里消除。
- `POST /api/preview` 接收 `station`、`at`、`lines`。每项是 `barcode`、`action`、可选的 `reason`。成功预览返回可用于确认的 `proof`。
- `POST /api/confirm` 接收 `requestId`、`draft`、`proof`。同一个确认编号及内容重试不会重新登记事件。旧稿货态改变时返回 409，并附重新检查信息。
- `GET /api/queue` 支持 `station`、`kind`、`phase` 和 `term`。`GET /api/cargo/<id>` 查询货件的航段与凭证线索。`GET /api/custody/<number>.csv` 下载已确认凭证。
- `GET /api/balance?station=cgo&first=0&last=1440` 的动作发生量只统计指定时间范围，当前逾期和暂停部分按最新货态判断，两者单位分别为票次和票数。
