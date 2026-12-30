import { parseChatRef } from '../../shared/chat-ref.js';
import type { SentinelMark } from '../../shared/sentinel-mark.js';
import { CONTINUE_PROMPT } from '../../shared/run-failure.js';
import { TASK_RUN_ID } from '../../shared/task-run-notice.js';
import type { DomainState } from '../store.js';
import { isSentinelChat, sentinelOfChannel } from './model.js';

/**
 * What a sentinel set in motion (docs/sentinel-bots.md): its runs, and its chat's turns nobody asked
 * for, start threads and tasks. What those do later still counts as the sentinel's, so it never
 * starts a loop, and nothing they bring back turns a sentinel on.
 */

const WS = 'ws:';
/** How far up a chain of threads it looks (threads nest a few deep at most). */
const MAX_UP = 12;

/**
 * The sentinel behind a conversation: its mark says so (it was made for one), a run of one made it,
 * or it is a thread or a worktree of such a one. None: yours.
 */
export function runBehind(st: Pick<DomainState, 'sentinel' | 'projects'>, channel: string | undefined): SentinelMark | undefined {
  let at = channel;
  for (let i = 0; at && i < MAX_UP; i++) {
    const id = at.startsWith(WS) ? at.slice(WS.length) : undefined;
    const ws = id === undefined ? undefined : st.projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
    if (ws?.sentinel) return ws.sentinel;
    // One from before the marks, or a run's chat in Your Mac.
    const made = sentinelOfChannel(st.sentinel, at);
    if (made?.runId) return { id: made.sentinel.id, runId: made.runId };
    at = ws?.thread?.parent ?? (ws?.chat ? `${WS}${ws.chat}` : undefined);
  }
  return undefined;
}

/**
 * The sentinel that led to this turn through messages between chats: its own prompt (Wake one of
 * your chats), or a message from its agent, straight here or passed on through other chats. Each of
 * those messages keeps the chain of the first one, and its card has its origin.
 */
export function wokenBy(st: Pick<DomainState, 'log' | 'sentinel' | 'projects'>, owner: string, requestId: string): SentinelMark | undefined {
  const origins = st.log.flatMap((l) => (l.type === 'agent' && l.origin ? [{ card: l, origin: l.origin }] : []));
  const chainId = origins.find(({ card }) => card.requestId === requestId && card.owner === owner)?.origin.chainId;
  if (chainId === undefined) return undefined;
  for (const { origin } of origins) {
    if (origin.chainId !== chainId) continue;
    if (origin.sentinel?.run) return { id: origin.sentinel.id, runId: origin.sentinel.run };
    const source = parseChatRef(origin.ref);
    const made = source?.owner === owner ? runBehind(st, source.channel) : undefined;
    if (made) return made;
  }
  return undefined;
}

type ChatLine = Extract<DomainState['log'][number], { type: 'chat' }>;

/** The message that asked for a request in a chat, if one shows there. */
const messageOf = (st: Pick<DomainState, 'log'>, channel: string, requestId: string): ChatLine | undefined =>
  st.log.find((l): l is ChatLine => l.type === 'chat' && l.channel === channel && l.request === requestId);

/**
 * The request a turn goes on with: "Continue where you left off" (your button, or Beluga once your
 * limit reset) is the turn it continues, with that one's rights and no more. Else the request itself.
 */
export function startOfTurn(st: Pick<DomainState, 'log'>, channel: string, requestId: string): string {
  let at = requestId;
  for (let i = 0; i < MAX_UP; i++) {
    const said = messageOf(st, channel, at);
    if (said?.text.trim() !== CONTINUE_PROMPT) return at;
    const upto = st.log.indexOf(said);
    const before = st.log.slice(0, upto).reverse().find((l) => l.type === 'agent' && l.channel === channel && l.requestId !== at);
    if (before?.type !== 'agent') return at;
    at = before.requestId;
  }
  return at;
}

/** Whether you typed or tapped this in a Sentinel chat: the chat shows it as said by you, and no agent, app or sentinel said it. */
export function saidByYou(st: Pick<DomainState, 'log'>, channel: string, requestId: string): boolean {
  const said = isSentinelChat(channel) ? messageOf(st, channel, requestId) : undefined;
  return Boolean(said && !said.byAgent && !said.bot && !said.fromApp && !said.outside && !said.via && said.text.trim() !== CONTINUE_PROMPT);
}

/** Whether a whale's owner wrote this somewhere else (outside.ts): theirs, but not typed here. */
export const saidOutside = (st: Pick<DomainState, 'log'>, channel: string, requestId: string): boolean => messageOf(st, channel, requestId)?.outside?.owner === true;

/** The worktree whose news Beluga wakes a chat with in this request (a task it started: Session.noticeToOwnClaude). */
export function taskNewsIn(st: Pick<DomainState, 'log'>, requestId: string): string | undefined {
  const row = st.log.find((l) => l.id === `${TASK_RUN_ID}${requestId}`);
  return row?.type === 'system' ? row.taskRun?.worktree : undefined;
}
