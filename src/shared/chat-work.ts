/**
 * Work asked for in a chat (BLG-1172): the chat agent starts it in a worktree, and the worktree
 * remembers where it was asked, so it reports back there. Browser-safe and pure: the daemon and
 * the screens both read it.
 */
import { isAssistant } from './assistant.js';

/** Where a worktree's work was asked for: the chat its reports go to, who asked, and its task. */
export interface AskedFrom {
  /** The chat: `room`, `dm:<peerId>`, `group:<id>` or one of Your Mac's (`mac:assistant[:<id>]`). */
  readonly chat: string;
  /** Someone else asked (a friend's request, a mention): they may follow the worktree. Unset: the owner did. */
  readonly by?: { readonly id: string; readonly name: string };
  /** The task it does, when it has one (its key, like BLG-12). */
  readonly key?: string;
}

/** A chat whose agent orchestrates: the room, a DM or a group (a friend's request is one too, see core/gateway). */
export const isWorkChat = (channel: string): boolean => channel === 'room' || channel.startsWith('dm:') || channel.startsWith('group:');

/** A chat a worktree may report back to: those, and Your Mac's chats. */
export const isReportChat = (channel: string | undefined): channel is string => channel !== undefined && (isWorkChat(channel) || isAssistant(channel));

/** What a report says happened: it finished, it stopped on an error, or it waits for an answer. */
export type ReportKind = 'done' | 'failed' | 'input';

/** How much of the worktree's own words a report quotes. */
const GIST = 280;

/** The first paragraph of a run's answer, on one line and short (empty: nothing to quote). */
export function gistOf(text: string, max = GIST): string {
  const first = text.trim().split(/\n\s*\n/)[0] ?? '';
  const line = first.replace(/^\s*(?:#+|>)\s*/gm, '').replace(/[*`]+/g, '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** The short message a worktree posts back into the chat that asked for its work. */
export function reportText(kind: ReportKind, work: { readonly name: string; readonly id: string; readonly key?: string }, said: string): string {
  const what = work.key ? `\`task:${work.key}\`` : `The worktree ${work.name}`;
  const where = `\`worktree:${work.id}\``;
  const gist = gistOf(said);
  if (kind === 'done') return `${what} finished in ${where}.${gist ? ` ${gist}` : ''}`;
  if (kind === 'failed') return `${what} stopped in ${where}.${gist ? ` ${gist}` : ''}`;
  return `${what} needs input in ${where}.${gist ? ` ${gist}` : ''}`;
}
