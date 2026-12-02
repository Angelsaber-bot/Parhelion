// Two controlled clients in a dedicated private room, using the actual Arena transport and input path.
// node --import tsx tools/latency-probe.ts [ws-url] [layout] [--room ABCDE] [--seconds 15] [--placement recommended|auto|wnam|enam] [--require-fast]
import { parseArgs } from 'node:util';
import { LAYOUTS, newRoomCode, normalizeRoomCode, PUBLIC_SERVER } from '../shared/protocol.ts';
import { runRoomProbe } from '../src/network/roomProbe.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { room: { type: 'string' }, seconds: { type: 'string', default: '15' }, placement: { type: 'string', default: 'recommended' }, 'require-fast': { type: 'boolean' } },
});
const [url = PUBLIC_SERVER, layoutName = '1v1'] = positionals;
const layout = LAYOUTS.find(value => value === layoutName);
const room = values.room === undefined ? newRoomCode() : normalizeRoomCode(values.room);
const seconds = Number(values.seconds);
const placement = (['recommended', 'auto', 'wnam', 'enam'] as const).find(value => value === values.placement);
if (!layout || !room || !placement || positionals.length > 2 || !Number.isFinite(seconds) || seconds < 2 || seconds > 300) {
  throw new Error('Usage: latency-probe.ts [ws-url] [1v1|1v2|2v2] [--room DEDICATED_CODE] [--seconds 2..300] [--placement recommended|auto|wnam|enam] [--require-fast]');
}

const report = await runRoomProbe({ url, layout, room, seconds, placement });
console.log(JSON.stringify(report, null, 2));
if (report.seats.some(seat => !seat.live.inputSnapshotAckMs)) throw new Error('Missing authoritative input confirmation in live snapshots.');
if (values['require-fast'] && report.seats.some(seat => !seat.live.roomRttMs || !seat.live.inputAppliedMs)) {
  throw new Error('The connected room did not provide both a live pong and executed-input feedback to each seat.');
}
