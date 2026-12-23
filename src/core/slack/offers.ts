import type { Workspace } from '../../workspaces/types.js';
import { familyIds, ownerIdOf } from '../threads/family.js';

/**
 * Which Slack threads can be offered a summary before a chat is merged, archived or deleted
 * (docs/slack.md). The dialogs and the daemon read the same rule. Pure and browser-safe.
 */

const WS = 'ws:';
/** How far up a thread tree the chat Slack started is looked for. */
const MAX_DEPTH = 8;

export type SlackEndKind = 'merge' | 'archive' | 'delete';

/** The chat above `channel` that has a Slack thread (itself, the chat a worktree is in, or a thread's parent at any depth). */
export function slackRootOf(all: readonly Workspace[], channel: string, hasThread: (chat: string) => boolean): string | undefined {
  const byId = new Map(all.map((w) => [w.id, w]));
  let at = channel;
  for (let i = 0; i <= MAX_DEPTH && at.startsWith(WS); i++) {
    if (hasThread(at)) return at;
    const w = byId.get(at.slice(WS.length));
    const up = w ? ownerIdOf(w) : undefined;
    if (!up) return undefined;
    at = `${WS}${up}`;
  }
  return undefined;
}

/**
 * The Slack chats that `what` ends for the picked workspaces (`ws:<id>`). A merge ends the work of the
 * chat above it; an archive or a delete ends the chats that go, never one above that stays.
 */
export function slackEndsOf(all: readonly Workspace[], ids: readonly string[], what: SlackEndKind, has: (chat: string) => boolean): string[] {
  const chats = what === 'merge' ? ids.flatMap((id) => slackRootOf(all, `${WS}${id}`, has) ?? []) : ids.flatMap((id) => [id, ...familyIds(all, id)]).map((id) => `${WS}${id}`).filter(has);
  return [...new Set(chats)];
}

/** Where a chat's summary goes, in words: "Slack #payments". A direct message has no channel name to say. */
export function slackPlace(all: readonly Workspace[], chat: string): string {
  const where = all.find((w) => `${WS}${w.id}` === chat)?.fromSlack?.where;
  return where?.startsWith('#') ? `Slack ${where}` : 'its Slack thread';
}
