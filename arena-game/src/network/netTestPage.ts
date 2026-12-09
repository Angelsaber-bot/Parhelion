import { bilingual as bi, createLanguageToggle, onLanguageChange } from '../../../shared-client/i18n/i18n.ts';
import { newRoomCode, normalizeRoomCode, PUBLIC_SERVER } from '../../shared/protocol.ts';
import { probeErrorText } from './probeErrorText.ts';
import {
  guestInviteUrl,
  runRoomProbe,
  type ProbePlacement,
  type ProbeSeat,
  type ProbeReport,
  type ProbeStage
} from './roomProbe.ts';

const byId = (id: string) => document.getElementById(id)!;
const start = byId('start') as HTMLButtonElement, cancel = byId('cancel') as HTMLButtonElement;
const placement = byId('placement') as HTMLSelectElement;
const status = byId('status');
const seconds = 30;
let controller: AbortController | undefined;
let stageNow: ProbeStage | undefined;
const backgroundError = () => new Error('Test cancelled because the page was hidden during measurement.');
const seat = byId('seat') as HTMLSelectElement;
const codeInput = byId('code') as HTMLInputElement;
const copyInvite = byId('copy-invite') as HTMLButtonElement;
const invitedRoom = normalizeRoomCode(new URLSearchParams(location.search).get('room'));
if (invitedRoom) { seat.value = 'B'; codeInput.value = invitedRoom; }

const placementNames = {
  recommended: () => bi('按实测线路选择', 'Choose from measured routes'),
  auto: () => bi('服务商默认选址', 'Cloudflare default'),
  wnam: () => bi('北美西部', 'Western North America'),
  enam: () => bi('北美东部', 'Eastern North America'),
};
const seatNames = {
  A: () => bi('双设备：创建房间', 'Two devices · host a room'),
  B: () => bi('双设备：加入房间', 'Two devices · join a room'),
  both: () => bi('单浏览器双席对照', 'Control · two seats in this browser'),
};
let sharedRoom = '', copied = false;
let lastReport: ProbeReport | undefined;
let statusText = () => '';

function setStatus(message: () => string) {
  statusText = message;
  status.textContent = message();
}
function describeSeat() {
  byId('intro').textContent = seat.value === 'both'
    ? bi('这个浏览器会占用甲、乙两个席位。保持前台，测量本机线路 30 秒。',
      'This browser occupies both seats. Keep it in the foreground to measure this connection for 30 seconds.')
    : bi('每台设备只占一个席位。跨网测试时，请让另一台设备使用另一条网络或校园子网。双方入场后，保持页面在前台 30 秒。',
      'Each device occupies one seat. To test across networks, connect the other device through a different network or school subnet. Keep both devices in the foreground during the 30-second match.');
}
function renderInvite() {
  copyInvite.textContent = copied ? bi('已复制', 'Copied') : bi('复制链接', 'Copy link');
  if (sharedRoom) byId('invite-message').textContent = bi('房间号 ', 'Room ') + sharedRoom +
    bi(' · 在另一台设备上打开此链接，点击开始。', ' · Open this link on the other device and start its test.');
}
function configureSeat() {
  byId('code-field').hidden = seat.value !== 'B';
  byId('placement-field').hidden = seat.value === 'B';
  byId('invite').hidden = true;
  describeSeat();
}
seat.onchange = configureSeat;
copyInvite.onclick = async () => {
  const link = byId('guest-link') as HTMLAnchorElement;
  try { await navigator.clipboard.writeText(link.href); copied = true; renderInvite(); }
  catch {
    const range = document.createRange();
    range.selectNodeContents(link);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
};

function tableRow(parent: HTMLElement, values: string[], header = false) {
  const row = document.createElement('tr');
  for (const value of values) {
    const cell = document.createElement(header ? 'th' : 'td');
    cell.textContent = value; row.append(cell);
  }
  parent.append(row);
}
function localizePage() {
  const title = bi('联机延迟测试', 'Online latency test');
  document.title = bi('竞技场 · ', 'Arena · ') + title;
  byId('title').textContent = title;
  byId('back').textContent = bi('返回竞技场', 'Back to Arena');
  byId('seat-label').textContent = bi('测速模式', 'Test mode');
  byId('code-label').textContent = bi('主机提供的房间号', 'Room code from the host');
  byId('placement-label').textContent = bi('新房间选区', 'New room placement');
  start.textContent = bi('开始 30 秒测速', 'Run 30-second test');
  cancel.textContent = bi('取消', 'Cancel');
  byId('results-title').textContent = bi('正式对局', 'Live match');
  byId('details-title').textContent = bi('查看原始测量数据', 'View raw measurements');
  for (const option of placement.options) option.text = placementNames[option.value as ProbePlacement]();
  for (const option of seat.options) option.text = seatNames[option.value as ProbeSeat]();
  byId('columns').replaceChildren();
  tableRow(byId('columns'), [
    bi('指标', 'Metric'),
    bi('席位', 'Seat'),
    bi('中位数', 'Median'),
    bi('第 95 百分位', 'P95'),
    bi('样本数', 'Samples'),
    bi('低于 30 毫秒', '< 30 ms'),
  ], true);
  describeSeat();
  renderInvite();
  status.textContent = statusText();
  if (lastReport) showReport(lastReport);
}

function showReport(report: ProbeReport) {
  const ms = bi(' 毫秒', ' ms');
  const seatName = (team: string) => team === 'A' ? bi('甲', 'A') : bi('乙', 'B');
  byId('topology').textContent = report.seatMode === 'both'
    ? bi('两个席位来自这个浏览器，结果反映同一条客户端线路。', 'Both seats used this browser and its network connection.')
    : bi('房间 ', 'Room ') + report.room + ' · ' + bi('本设备席位 ', 'This device measured seat ') + seatName(report.seatMode) +
    bi('。是否跨网取决于两台设备实际接入的网络或校园子网。',
      '. The networks or school subnets used are determined by how the two devices were connected.');
  const rows = byId('rows');
  rows.replaceChildren();
  const edgeEcho = report.edgeWebSocket, wsTimes = edgeEcho?.roundTripMs;
  tableRow(rows, [
    bi('边缘节点长连接往返', 'Edge WebSocket round trip') + (edgeEcho ? ' · ' + edgeEcho.ingress : ''),
    '—', wsTimes ? wsTimes.p50 + ms : '—', wsTimes ? wsTimes.p95 + ms : '—',
    String(wsTimes?.n ?? 0), edgeEcho?.under30Pct != null ? edgeEcho.under30Pct + '%' : '—',
  ]);
  for (const seat of report.seats) {
    const s = seat.live;
    const measures = [
      [bi('房间往返', 'Room round trip'), s.roomRttMs, ms, s.roomRttUnder30Pct],
      [bi('输入执行确认', 'Input execution confirmation'), s.inputAppliedMs, ms, s.inputAppliedUnder30Pct],
      [bi('快照确认输入', 'Input confirmed in snapshot'), s.inputSnapshotAckMs, ms, null],
      [bi('快照间隔', 'Snapshot interval'), s.snapshotGapMs, ms, null],
      [bi('服务器排队输入', 'Inputs queued on server'), s.serverQueueInputs, '', null],
    ] as const;
    for (const [name, metric, unit, under30] of measures) tableRow(rows, [
      name, seatName(seat.team), metric ? metric.p50 + unit : '—', metric ? metric.p95 + unit : '—',
      String(metric?.n ?? 0), under30 === null ? '—' : under30 + '%',
    ]);
  }
  const edge = report.edgeHealth, times = edge?.httpRoundTripIncludingClientOverheadMs;
  const edgeColo = edge?.ingressColos.join(', ') || '—';
  byId('edge').textContent = times
    ? bi('边缘节点网页请求往返（含客户端开销）', 'HTTP round trip to edge (includes client overhead)') +
    ' · ' + edgeColo + ' · ' + bi('中位数 ', 'Median ') + times.p50 + ms + bi(' · 第 95 百分位 ', ' · P95 ') + times.p95 + ms + bi(' · 样本数 ', ' · n=') + times.n
    : bi('边缘节点网页请求测量不可用。', 'The HTTP edge measurement is unavailable.');
  const selected = report.requestedPlacement;
  const routes = report.routeComparison;
  const routeCheck = report.routeCheck;
  const candidates = Object.entries(routeCheck?.candidates ?? {}).map(([id, probe]) =>
    (placementNames[id as ProbePlacement]?.() ??
      id) + ' ' + (probe.ingress ??
        '—') + ' ' + (probe.medianMs === undefined ? '—' : probe.medianMs.toFixed(1) + ms) +
    (routes && probe.ingress && probe.ingress !== routes.ingress ? bi('（入口不同）', ' (different ingress)') : ''),
  ).join(' · ');
  const outcomes = {
    unavailable: bi('线路探测不可用。', 'Route probes unavailable.'),
    'outside-region': bi('此入口不支持北美选区探测。', 'North American route probes are unavailable at this ingress.'),
    'default-unavailable': bi('默认线路未取得足够样本，保留默认选址。', 'Default route had too few samples. Using default placement.'),
    'no-comparable-region': bi('没有取得可与默认线路同入口比较的区域样本。', 'No regional samples shared the default route’s ingress.'),
    compared: '',
  };
  byId('routes').textContent = (selected ? bi('本场请求的房间选址：', 'Requested placement for this match: ') + placementNames[selected]() : '') +
    (candidates ? ' · ' + bi('候选线路中位数：', 'Candidate route medians: ') + candidates : '') +
    (routeCheck && outcomes[routeCheck.outcome] ? ' · ' + outcomes[routeCheck.outcome] : '');
  byId('raw').textContent = JSON.stringify(report, null, 2);
  byId('results').hidden = false;
}

function progress(stage: ProbeStage, elapsed: number) {
  stageNow = stage;
  if (stage === 'live' && document.hidden) { controller?.abort(backgroundError()); return; }
  setStatus(() => ({
    routes: bi('正在比较可用线路…', 'Comparing available routes…'),
    connecting: bi('正在创建双人私房…', 'Opening the private match…'),
    waiting: bi('已入座，正在等待另一台设备加入（最多三分钟）…', 'Connected. Waiting up to three minutes for the other device…'),
    warmup: bi('等待对局倒计时…', 'Waiting for the match countdown…'),
    live: bi('正在测量对局', 'Measuring the live match') + ' · ' + elapsed + ' / ' + seconds + bi(' 秒', ' s'),
    'edge-ws': bi('正在测量边缘节点长连接往返…', 'Measuring the WebSocket round trip to the edge…'),
    edge: bi('正在测量边缘节点网页请求往返…', 'Measuring the HTTP round trip to the edge…'),
  })[stage]);
}
cancel.onclick = () => controller?.abort();
window.addEventListener('pagehide', () => controller?.abort());
document.addEventListener('visibilitychange', () => {
  // Hosts can briefly switch apps to share the invitation while the opposite seat is empty.
  if (document.hidden && stageNow !== 'waiting' && stageNow !== 'warmup') controller?.abort(backgroundError());
});
start.onclick = async () => {
  if (controller) return;
  const seatMode = seat.value as ProbeSeat;
  const code = seatMode === 'B' ? normalizeRoomCode(codeInput.value) : newRoomCode();
  if (!code) {
    setStatus(() => bi('请输入主机提供的五位房间号。', 'Enter the host’s five-character room code.'));
    codeInput.focus(); return;
  }
  lastReport = undefined; sharedRoom = ''; copied = false;
  controller = new AbortController();
  const { signal } = controller;
  start.disabled = true; placement.disabled = true; seat.disabled = true; codeInput.disabled = true;
  cancel.hidden = false; byId('results').hidden = true; byId('invite').hidden = true;
  try {
    const report = await runRoomProbe({
      url: PUBLIC_SERVER,
      seconds,
      seat: seatMode,
      room: code,
      placement: placement.value as ProbePlacement,
      signal,
      onProgress: progress,
      onSeated: room => {
        if (seatMode !== 'A') return;
        sharedRoom = room; copied = false; renderInvite();
        const invite = guestInviteUrl(room, location.href);
        const link = byId('guest-link') as HTMLAnchorElement;
        link.href = invite; link.textContent = invite;
        byId('invite').hidden = false;
      },
    });
    lastReport = report;
    showReport(report);
    setStatus(() => report.seats.every(s => s.live.roomRttMs && s.live.inputAppliedMs)
      ? bi('测速完成。', 'Test complete.')
      : bi('测速完成。部分房间回包未收到，缺失项已标出。', 'Test complete. Some room responses were missing.'));
  } catch (error) {
    setStatus(() => signal.aborted && signal.reason?.name === 'AbortError'
      ? bi('测速已取消。', 'Test cancelled.')
      : probeErrorText(error));
  } finally {
    controller = undefined;
    stageNow = undefined;
    start.disabled = false;
    placement.disabled = false;
    seat.disabled = false;
    codeInput.disabled = false; cancel.hidden = true; byId('invite').hidden = true;
  }
};

createLanguageToggle(byId('language'));
configureSeat();
localizePage();
onLanguageChange(localizePage);
