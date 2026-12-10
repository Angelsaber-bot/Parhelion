import { bilingual } from '../../../shared-client/i18n/i18n';

/** Only player-actionable outcomes are shown. Relay reasons never become interface copy. */
export function connectionNotice(detail?: string) {
  switch (detail) {
    case 'timeout': return bilingual('连接超时，请重试。', 'Connection timed out. Try again.');
    case 'host-left': return bilingual('房主已离开房间。', 'The host left the room.');
    case 'missing': return bilingual('未找到房间。请确认房间码后重试。', 'Room unavailable. Check the code and try again.');
    case 'occupied': return bilingual('房间码已在使用。请重新创建房间。', 'That code is in use. Create a new room.');
    case 'full': return bilingual('房间已满，请稍后再试。', 'The room is full. Try again when a seat opens.');
    default: return bilingual('连接中断。请检查网络后重试。', 'Connection lost. Check your connection and try again.');
  }
}
