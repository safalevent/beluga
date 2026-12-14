import type { LogItem } from '@beluga/core/store.js';
import { isRunning } from '@beluga/ui/format.js';
import { decodeFailure } from '@beluga/shared/run-failure.js';
import { autoContinues } from '@beluga/shared/auto-continue.js';
import { assistantChatTitle } from '@beluga/shared/assistant.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import type { Project } from '@beluga/workspaces/types.js';

/**
 * Chats your agent stopped in on its own, the same way at about the same time: the connection to
 * Anthropic dropped, its API failed, Claude Code crashed, or Beluga itself closed mid-turn. When one goes down, several usually
 * do, so the failed card offers Continue for this chat and Continue All for every one of them.
 * Usage limits (they continue on their own), sign-ins (Continue would fail again) and runs you
 * stopped are left out.
 */

/** The ways a run fails that one more Continue fixes. */
const TRANSIENT = new Set(['network', 'api', 'crash']);

export interface StalledChat {
  readonly channel: string;
  /** Its name, as the sidebar says it. */
  readonly title: string;
}

interface StalledState {
  readonly log: readonly LogItem[];
  readonly selfId: string;
  readonly projects: readonly Project[];
}

/** A chat's name: its worktree's, or the Your Mac chat's title. */
function titleOf(state: StalledState, channel: string): string | undefined {
  if (channel.startsWith('ws:')) {
    const ws = findWorkspace(state.projects, channel.slice(3));
    return ws && !ws.archived ? ws.name : undefined;
  }
  if (channel.startsWith('mac:')) return assistantChatTitle(channel, state.log);
  return 'Sentinel chat';
}

/** Every chat whose newest run is yours and stopped on a dropped connection, a failed API or a crash, with nothing running there now. */
export function stalledChats(state: StalledState): StalledChat[] {
  const last = new Map<string, Extract<LogItem, { type: 'agent' }>>();
  const busy = new Set<string>();
  for (const item of state.log) {
    if (item.type !== 'agent' || !autoContinues(item.channel)) continue;
    last.set(item.channel, item);
    if (isRunning(item.status)) busy.add(item.channel);
  }
  const out: StalledChat[] = [];
  for (const [channel, card] of last) {
    if (busy.has(channel) || card.owner !== state.selfId) continue;
    // Beluga quit or crashed while it ran (status 'interrupted'): that cuts off every chat at once.
    if (card.status !== 'interrupted') {
      const kind = card.status === 'error' ? decodeFailure(card.text)?.kind : undefined;
      if (!kind || !TRANSIENT.has(kind)) continue;
    }
    const title = titleOf(state, channel);
    if (title !== undefined) out.push({ channel, title });
  }
  return out;
}

/** "Continued 3 chats: Login fix, Docs, Billing" (names past four shown as "and 2 more"). */
export function continuedWords(titles: readonly string[]): string {
  const shown = titles.slice(0, 4).join(', ');
  const more = titles.length > 4 ? ` and ${titles.length - 4} more` : '';
  return `Continued ${titles.length} ${titles.length === 1 ? 'chat' : 'chats'}: ${shown}${more}`;
}
