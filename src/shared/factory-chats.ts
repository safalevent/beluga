import { z } from 'zod';
import { AgentRef, MAX_TEXT } from '../protocol.js';
import { isAddressableChannel } from './chat-ref.js';

/**
 * A factory's chats for the chat tools of a member's own agent (`factory.chats.*`): what goes there
 * and what comes back. The factory decides each call by who the member is there. Its answers are
 * checked here too, as they come from another computer: a chat is named by its channel alone, and
 * the member's side makes the ref, so no answer can name a chat of the member's own. Zod only.
 */

/** A chat or worktree there. Its own Mac, Sentinel and room conversations are no member's. */
export const FactoryChatChannel = z.string().regex(/^ws:[\w:.-]{1,80}$/);
export const FactoryChatState = z.enum(['idle', 'working', 'archived']);
const limit = z.number().int().min(1).max(200).optional();

export const FactoryChatsFind = z.object({ query: z.string().min(1).max(200).optional(), state: FactoryChatState.optional(), limit });
export const FactoryChatRead = z.object({ view: z.enum(['messages', 'activity']).optional(), after: z.string().min(1).max(200).optional(), limit });
export const FactoryChatsSearch = z.object({ state: FactoryChatState.optional(), limit });

/** A message from an agent in a chat of the member's. */
export const FactoryChatSend = z.object({
  channel: FactoryChatChannel,
  text: z.string().min(1).max(MAX_TEXT),
  /** The sender's id for it: the same one sends one time, and `factory.chats.wait` takes it. */
  id: z.string().uuid(),
  steer: z.boolean().optional(),
  replyWanted: z.boolean().optional(),
  /** The chat it comes from. Whose that is, the factory takes from the link. */
  from: z.object({ channel: z.string().refine(isAddressableChannel), title: z.string().max(200), agent: AgentRef, chainId: z.string().min(1).max(200), hop: z.number().int().min(1).max(1000) }),
});
export type FactoryChatSend = z.infer<typeof FactoryChatSend>;

const Row = z.object({
  channel: FactoryChatChannel,
  title: z.string().max(1000).optional(),
  kind: z.string().max(40),
  state: z.string().max(40),
  lastActivity: z.string().max(40),
  /** Whether the member may write in it; else they only read it. */
  canSend: z.boolean(),
});
const Item = z.object({ pos: z.string().max(300), ts: z.string().max(40), author: z.string().max(300), provenance: z.string().max(40), kind: z.string().max(40), text: z.string().max(5000), truncated: z.literal(true).optional() });
const Excerpt = z.object({ pos: z.string().max(300).optional(), after: z.string().max(300).optional(), ts: z.string().max(40), author: z.string().max(300), text: z.string().max(5000) });

export const FactoryChatRows = z.object({ chats: z.array(Row).max(200) });
export type FactoryChatRows = z.infer<typeof FactoryChatRows>;
export const FactoryChatPage = z.object({ title: z.string().max(1000).optional(), total: z.number().int(), items: z.array(Item).max(200), next: z.string().max(300).optional() });
export type FactoryChatPage = z.infer<typeof FactoryChatPage>;
export const FactoryChatHits = z.object({ chats: z.array(Row.extend({ matches: z.number().int(), excerpts: z.array(Excerpt).max(10) })).max(200) });
export type FactoryChatHits = z.infer<typeof FactoryChatHits>;
/** A refusal is an answer, so the sender knows for sure that nothing went. */
export const FactoryChatSent = z.union([z.object({ delivery: z.enum(['started', 'queued', 'steered']) }), z.object({ refused: z.string().max(60), retryAt: z.number().optional() })]);
export type FactoryChatSent = z.infer<typeof FactoryChatSent>;
/** 'unknown': the factory has no such message of this member (it never came, or the factory started again since). */
export const FactoryChatOutcome = z.object({ state: z.enum(['queued', 'working', 'answered', 'failed', 'lost', 'unknown']), answer: z.string().optional() });
export type FactoryChatOutcome = z.infer<typeof FactoryChatOutcome>;

/** The longest one `factory.chats.wait` holds: under a call's own time on the link. */
export const MAX_WAIT_THERE_MS = 15_000;
