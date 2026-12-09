import { bilingual } from '../../../shared-client/i18n/i18n.ts';
import { ROOM_CODE_IN_USE, ROOM_NO_SEAT, ROOM_NOT_OPEN, RULES_MISMATCH } from '../../shared/protocol.ts';

const failures = new Map<string, string>([
  ['A two-device test requires a private 1v1 room.', '双设备测速需要一间一对一私房。'],
  ['Joining seat B requires the host’s private room code.', '加入乙席前，请输入房主提供的房间号。'],
  ['Room already occupied; use a fresh private code.', '房间已有人使用，请换一个新房间号。'],
  ['Use a dedicated private room with one diagnostic client on each team.', '请为测速创建专用私房，每队只加入一台测速设备。'],
  ['The other seat changed during the live measurement.', '测速期间另一席更换了设备，请重新开始。'],
  ['The other seat left before the live measurement finished.', '另一台设备在测速完成前离开了房间。'],
  ['Timed out waiting for both private seats to enter the live phase.', '等待两台设备进入对局超时，请确认对方已加入房间。'],
  ['round ended during sampling', '对局在测速完成前结束了。'],
  ['Test cancelled because the page was hidden during measurement.', '测速期间页面转入后台，测试已取消。'],
  [ROOM_NO_SEAT, '房间没有空位，请向房主确认房间号和人数。'],
  [ROOM_NOT_OPEN, '房间尚未开放，请向房主确认房间号。'],
  [ROOM_CODE_IN_USE, '房间号已被使用，请换一个新房间号。'],
]);

export function probeErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const zh = failures.get(message);
  if (zh) return bilingual(zh, message);
  if (message === 'timeout') return bilingual('连接测速服务器超时，请重试。', 'The connection timed out. Try again.');
  const disconnect = /^(?:disconnected|连接被关闭) \((\d+)\)$/.exec(message);
  if (disconnect) return bilingual(`测速连接已断开（${disconnect[1]}）。`, `Test connection closed (${disconnect[1]}).`);
  if (message === RULES_MISMATCH || message.includes('Arena content mismatch') || message.includes('服务器版本握手超时')) {
    return bilingual('游戏版本不一致，请刷新两台设备上的页面。', 'Game versions differ. Refresh the page on both devices.');
  }
  return bilingual('无法完成联机测速，请检查连接并重试。', 'The network test could not finish. Check the connection and try again.');
}
