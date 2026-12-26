import { botChannel, moodOf } from '@beluga/core/sentinel/bot.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { type LogItem, busyChannels } from '@beluga/core/store.js';
import type { Mood } from '@beluga/shared/creature.js';
import { useApp } from '../../lib/beluga.js';
import { useClock } from '../../lib/window-active.js';

/** What every sentinel asks of the log on each change, worked out once for all of them. */
const kept = new WeakMap<readonly LogItem[], { readonly busy: ReadonlySet<string>; readonly last: ReadonlyMap<string, LogItem> }>();
function readLog(log: readonly LogItem[]) {
  const had = kept.get(log);
  if (had) return had;
  const last = new Map<string, LogItem>();
  for (const l of log) if (l.channel.startsWith('sentinel-chat:') && (l.type === 'chat' || (l.type === 'agent' && l.text))) last.set(l.channel, l);
  const now = { busy: busyChannels(log), last };
  kept.set(log, now);
  return now;
}

/** How a sentinel looks right now (core's moodOf, and whether it answers you this moment). */
export function useMood(item: Sentinel): Mood {
  // What went well a while ago stops showing on its face.
  const now = useClock(true, 60_000);
  return useApp((st) => moodOf(st.sentinel, item, now, readLog(st.log).busy.has(botChannel(item.id))));
}

/** The last thing said in its chat: its words and when, and whether you wrote them. */
export function useLastSaid(id: string): { readonly text: string; readonly at: number; readonly you: boolean } | undefined {
  const last = useApp((st) => readLog(st.log).last.get(botChannel(id)));
  if (!last || !('text' in last) || !last.text) return undefined;
  return { text: last.text, at: last.type === 'agent' ? (last.endTs ?? last.ts) : last.ts, you: last.type === 'chat' && !last.byAgent };
}
