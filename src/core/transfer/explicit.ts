import { askedForFile } from '../../shared/transfer-policy.js';
import type { LogItem } from '../store.js';

/** Your latest own message in a conversation (typed by you: not your agent's, not an external agent's). */
export function lastOwnMessage(log: readonly LogItem[], channel: string | undefined, selfId: string): string | undefined {
  if (!channel) return undefined;
  for (let i = log.length - 1; i >= 0; i--) {
    const item = log[i]!;
    if (item.type === 'chat' && item.channel === channel && item.from === selfId && !item.byAgent && !item.via) return item.text;
  }
  return undefined;
}

/** Your own latest message there asked for this file ("get me the build zip"): it comes without a prompt, below 2 GB. */
export function userAskedFor(log: readonly LogItem[], channel: string | undefined, selfId: string, fileName: string): boolean {
  return askedForFile(lastOwnMessage(log, channel, selfId), fileName);
}
