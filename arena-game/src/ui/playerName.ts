import { bilingual } from '../../../shared-client/i18n/i18n.ts';
import type { PlayerSnap } from '../../shared/match.ts';
import { POSTS } from '../../shared/maps/trainingRange.ts';

export type PlayerLabel = Pick<PlayerSnap, 'id' | 'bot' | 'name'> | string;
const targets = new Map<string,
  readonly [string,
    string]>(POSTS.map(post => [post.label[1], [post.label[0].replace(/(\d+)m /, '$1 米'), post.label[1]]]));
targets.set('Moving target', ['横移靶', 'Moving target']);
targets.set('Stationary target', ['固定靶', 'Stationary target']);

/** Localize authored participants only. Human names are displayed verbatim. */
export function playerName(player: PlayerLabel): string {
  if (typeof player === 'string') return player;
  if (!player.bot) return player.name;
  if (player.id.startsWith('dummy-')) {
    const label = targets.get(player.name);
    if (label) return bilingual(...label);
  }
  const bot = /^Bot (\d+)$/.exec(player.name);
  return bot ? bilingual(`人机 ${bot[1]}`, player.name) : player.name;
}
