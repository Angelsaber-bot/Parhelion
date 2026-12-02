import { bilingual as bi, getLanguage } from '../../../shared-client/i18n.ts';
import { PUBLIC_SERVER } from '../../shared/protocol.ts';
import { runRoomProbe, type ProbePlacement, type ProbeReport, type ProbeStage } from './roomProbe.ts';

const byId = (id: string) => document.getElementById(id)!;
const start = byId('start') as HTMLButtonElement, cancel = byId('cancel') as HTMLButtonElement;
const placement = byId('placement') as HTMLSelectElement;
const status = byId('status');
const seconds = 30;
let controller: AbortController | undefined;

document.documentElement.lang = getLanguage() === 'en' ? 'en' : 'zh-CN';
const placementNames = {
  recommended: bi('按实测线路选择', 'Choose from measured routes'),
  auto: bi('Cloudflare 默认选址', 'Cloudflare default'),
  wnam: bi('北美西部', 'Western North America'),
  enam: bi('北美东部', 'Eastern North America'),
};
for (const option of placement.options) option.text = placementNames[option.value as ProbePlacement];
const title = bi('联机延迟测试', 'Online latency test');
document.title = 'Arena · ' + title;
byId('title').textContent = title;
byId('back').textContent = bi('返回 Arena', 'Back to Arena');
byId('intro').textContent = bi(
  '这个浏览器会以两名玩家加入同一间临时私房，连续测量 30 秒。测试时请保持页面在前台。',
  'This browser joins a temporary private match as two players and measures it for 30 seconds. Keep the page in the foreground.',
);
byId('placement-label').textContent = bi('新房间选区', 'New room placement');
start.textContent = bi('开始 30 秒测速', 'Run 30-second test');
cancel.textContent = bi('取消', 'Cancel');
byId('results-title').textContent = bi('正式对局', 'Live match');
byId('details-title').textContent = bi('查看完整测量数据', 'View full measurements');

function tableRow(parent: HTMLElement, values: string[], header = false) {
  const row = document.createElement('tr');
  for (const value of values) {
    const cell = document.createElement(header ? 'th' : 'td');
    cell.textContent = value; row.append(cell);
  }
  parent.append(row);
}
tableRow(byId('columns'), [
  bi('指标', 'Metric'), bi('席位', 'Seat'), bi('中位数', 'Median'), 'P95', bi('样本数', 'Samples'), '< 30 ms',
], true);

function showReport(report: ProbeReport) {
  const rows = byId('rows');
  rows.replaceChildren();
  const edgeEcho = report.edgeWebSocket, wsTimes = edgeEcho?.roundTripMs;
  tableRow(rows, [
    bi('边缘节点 WS 往返', 'Edge WebSocket round trip') + (edgeEcho ? ' · ' + edgeEcho.ingress : ''),
    '—', wsTimes ? wsTimes.p50 + ' ms' : '—', wsTimes ? wsTimes.p95 + ' ms' : '—',
    String(wsTimes?.n ?? 0), edgeEcho?.under30Pct != null ? edgeEcho.under30Pct + '%' : '—',
  ]);
  for (const seat of report.seats) {
    const s = seat.live;
    const measures = [
      [bi('房间往返', 'Room round trip'), s.roomRttMs, ' ms', s.roomRttUnder30Pct],
      [bi('输入执行确认', 'Input execution confirmation'), s.inputAppliedMs, ' ms', s.inputAppliedUnder30Pct],
      [bi('快照确认输入', 'Input confirmed in snapshot'), s.inputSnapshotAckMs, ' ms', null],
      [bi('快照间隔', 'Snapshot interval'), s.snapshotGapMs, ' ms', null],
      [bi('服务器排队输入', 'Inputs queued on server'), s.serverQueueInputs, '', null],
    ] as const;
    for (const [name, metric, unit, under30] of measures) tableRow(rows, [
      name, seat.team, metric ? metric.p50 + unit : '—', metric ? metric.p95 + unit : '—',
      String(metric?.n ?? 0), under30 === null ? '—' : under30 + '%',
    ]);
  }
  const edge = report.edgeHealth, times = edge?.httpRoundTripIncludingClientOverheadMs;
  const edgeColo = edge?.ingressColos.join(', ') || '—';
  byId('edge').textContent = times
    ? bi('边缘节点 HTTP 往返（含客户端开销）', 'HTTP round trip to edge (includes client overhead)') +
      ' · ' + edgeColo + ' · ' + bi('中位数 ', 'Median ') + times.p50 + ' ms · P95 ' + times.p95 + ' ms · n=' + times.n
    : bi('边缘节点 HTTP 测量不可用。', 'The HTTP edge measurement is unavailable.');
  const selected = report.requestedPlacement;
  const routes = report.routeComparison;
  const routeCheck = report.routeCheck;
  const candidates = Object.entries(routeCheck?.candidates ?? {}).map(([id, probe]) =>
    id + ' ' + (probe.ingress ?? '—') + ' ' + (probe.medianMs === undefined ? '—' : probe.medianMs.toFixed(1) + ' ms') +
      (routes && probe.ingress && probe.ingress !== routes.ingress ? bi('（入口不同）', ' (different ingress)') : ''),
  ).join(' · ');
  const outcomes = {
    unavailable: bi('线路探测不可用。', 'Route probes unavailable.'),
    'outside-region': bi('此入口不支持北美选区探测。', 'North American route probes are unavailable at this ingress.'),
    'default-unavailable': bi('默认线路未取得足够样本，保留默认选址。', 'Default route had too few samples. Using default placement.'),
    'no-comparable-region': bi('没有取得可与默认线路同入口比较的区域样本。', 'No regional samples shared the default route’s ingress.'),
    compared: '',
  };
  byId('routes').textContent = (selected ? bi('本场请求的房间选址：', 'Requested placement for this match: ') + placementNames[selected] : '') +
    (candidates ? ' · ' + bi('候选线路中位数：', 'Candidate route medians: ') + candidates : '') +
    (routeCheck && outcomes[routeCheck.outcome] ? ' · ' + outcomes[routeCheck.outcome] : '');
  byId('raw').textContent = JSON.stringify(report, null, 2);
  byId('results').hidden = false;
}

function progress(stage: ProbeStage, elapsed: number) {
  const labels = {
    routes: bi('正在比较可用线路…', 'Comparing available routes…'),
    connecting: bi('正在创建双人私房…', 'Opening the private match…'),
    warmup: bi('等待对局倒计时…', 'Waiting for the match countdown…'),
    live: bi('正在测量对局', 'Measuring the live match') + ' · ' + elapsed + ' / ' + seconds + ' s',
    'edge-ws': bi('正在测量边缘节点 WebSocket 往返…', 'Measuring the WebSocket round trip to the edge…'),
    edge: bi('正在测量边缘节点 HTTP 往返…', 'Measuring the HTTP round trip to the edge…'),
  };
  status.textContent = labels[stage];
}
cancel.onclick = () => controller?.abort();
window.addEventListener('pagehide', () => controller?.abort());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) controller?.abort(new Error(bi('页面转入后台，测速已取消。', 'Test cancelled because the page moved to the background.')));
});
start.onclick = async () => {
  if (controller) return;
  controller = new AbortController();
  const { signal } = controller;
  start.disabled = true; placement.disabled = true; cancel.hidden = false; byId('results').hidden = true;
  try {
    const report = await runRoomProbe({ url: PUBLIC_SERVER, seconds, placement: placement.value as ProbePlacement, signal, onProgress: progress });
    showReport(report);
    status.textContent = report.seats.every(s => s.live.roomRttMs && s.live.inputAppliedMs)
      ? bi('测速完成。', 'Test complete.')
      : bi('测速完成。部分房间回包未收到，缺失项已标出。', 'Test complete. Some room responses were missing.');
  } catch (error) {
    status.textContent = signal.aborted && signal.reason?.name === 'AbortError'
      ? bi('测速已取消。', 'Test cancelled.')
      : (error instanceof Error ? error.message : String(error));
  } finally {
    controller = undefined; start.disabled = false; placement.disabled = false; cancel.hidden = true;
  }
};
