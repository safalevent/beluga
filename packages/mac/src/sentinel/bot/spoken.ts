import { botOf, sentinelOfBotChannel } from '@beluga/core/sentinel/bot.js';
import type { AppState } from '@beluga/core/store.js';
import { dndActive } from '@beluga/shared/quiet.js';

/** What a sentinel with a voice says aloud (speak.ts), and when: pure. */

/** Older than this isn't said any more: what waited behind a long one. */
const FRESH_MS = 5 * 60_000;
/** No agent's turn is looked at further back than this. */
const LONGEST_TURN_MS = 6 * 60 * 60_000;
const SAY_MAX = 260;
/** One message to say: the same one is said once. */
export interface Saying {
  readonly id: string;
  readonly words: string;
}

type Heard = Pick<AppState, 'log' | 'sentinel'>;

/** The first sentence or two of a message, as said: no code, links' addresses, tables or marks. '' when nothing can be said. */
export function spokenStart(text: string, max = SAY_MAX): string {
  const lines = text
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '').replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$|[.,;:!?])/g, '$1$2').replace(/\b(?:sentinel|task|worktree|chat|badge|kbd|delta|spark|time|progress):\S+/g, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l && !/^[|:\-\s]+$/.test(l) && !l.startsWith('|') && !/^view:/.test(l));
  // A line is a sentence at least; within one, a stop with a space after it ends one ("1.5" doesn't).
  const sentences = lines.flatMap((l) => (/[.!?…:]$/.test(l) ? l : `${l}.`).split(/(?<=[.!?…])\s+/));
  const said = [sentences[0], sentences[1]].filter(Boolean).join(' ').replace(/:$/, '.');
  if (said.length <= max) return said;
  const first = sentences[0] ?? '';
  return first.length <= max ? first : `${first.slice(0, max).replace(/\s+\S*$/, '')}.`;
}

/** The oldest message a sentinel with a voice wrote since then that wasn't said yet. */
export function nextToSay(st: Heard, said: ReadonlySet<string>, since: number, now: number): Saying | undefined {
  let found: Saying | undefined;
  for (let i = st.log.length - 1; i >= 0; i--) {
    const l = st.log[i]!;
    if (l.ts < now - LONGEST_TURN_MS) break;
    if (l.type !== 'agent' && l.type !== 'chat') continue;
    // What it writes by itself, or its agent's answer once it is whole.
    const at = l.type === 'chat' ? (l.bot ? l.ts : undefined) : l.status === 'done' ? (l.endTs ?? l.ts) : undefined;
    if (at === undefined || at <= since || now - at > FRESH_MS || said.has(l.id)) continue;
    const s = sentinelOfBotChannel(st.sentinel.items, l.channel);
    if (!s || !botOf(s).voice) continue;
    const words = spokenStart(l.text);
    if (words) found = { id: l.id, words };
  }
  return found;
}

/** Which sentinels speak now; '' when none does, or you asked for quiet. */
export const whoSpeaks = (st: Pick<AppState, 'sentinel' | 'prefs' | 'network'>): string =>
  dndActive(st.prefs.notify) || st.network.self?.presence.state === 'dnd' ? '' : st.sentinel.items.filter((s) => botOf(s).voice).map((s) => s.id).join(' ');
