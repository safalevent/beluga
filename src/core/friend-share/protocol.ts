import { z } from 'zod';
import { AgentRef } from '../../protocol.js';
import { isZone } from '../sentinel/clock.js';
import { Left, Moment, Thought } from '../sentinel/cover-model.js';
import { StampsSchema, WHALE_DEF_MAX, WhaleDefSchema } from '../sentinel/whale-def.js';
import { shareableBranch } from '../../workspaces/plastic-tasks.js';

/**
 * What two friends' Macs say about the things they share, inside the mesh's `share` frame (a
 * Noise link between the two of them; see docs/network.md, "Sharing with friends"). Each message
 * rides in a frame `{f, m}` the other side acknowledges (`{ack}`), like the gateway's.
 *
 * - `project`: the owner's project as the friend sees it now (name, icon, worktrees, who else is
 *   in it, their role). Sent whenever any of that changes; the newest replaces what waits.
 * - `unshare`: the owner took it back. `leave`: the friend left it.
 * - `history`: a worktree's recent conversation, once, when it's first shared with them; `more`:
 *   there's earlier. `history_request` asks for the page before `before` (a time), answered with a
 *   `history` carrying that `before`: the whole conversation comes a page at a time, as they scroll.
 * - `body`: one of today's room messages about a shared worktree or folder (its chat, requests to
 *   its Claude and what that Claude does, its files), checked on arrival as if it came from the
 *   room. `as`: a chat the owner passes on from someone else in the worktree.
 * - `folder`: a folder the owner shares with them (`active: false`: no longer).
 * - A whole project's `project` carries `copy` (with the repository's https address when it has
 *   one): the friend makes their own copy (copy.ts). When they can't clone it, `copy_request` asks
 *   the owner's Mac for a bundle of it, and `copy_ready` says where to fetch it (or `copy_failed`).
 *   `repo`: that address for a project shared a worktree at a time too (a fork looks for it in yours).
 * - `chats`: the owner's plain chats (no project folder), each shared on its own: a friend gets
 *   their conversation and Scratch, never a copy or a fork.
 * - `fork_request`: a friend who works in one of your worktrees wants their own fork of it on their
 *   Mac (fork.ts), with the commits they `have` (left out of the pack). Only a friend the project's
 *   `forks` lets may (BLG-1019); secrets they get only with `forks: secrets`. `fork_ready` says where to
 *   fetch the pack and how many `files` are in it, for its progress (or `fork_failed`, why not).
 *   A Plastic task's pending work is a shelve on its server: `fork_taken` tells the owner's Mac it was
 *   applied (or couldn't be), so it deletes it.
 * - `chat_knock`: a friend has the link of a chat of yours and asks to be let in (chat-knock.ts); `ws` is
 *   the id in that link. `chat_knock_answer`: the role they got, or `no` (declined, or the
 *   chat went meanwhile). A chat that isn't there gets no answer. `chat_knock_cancel`: they took it back.
 * - `whale_*`: a whale shared with this friend (whales.ts), named by the share's `id`, only to a Beluga that
 *   says `share.whale`. `whale_offer`: what it is and needs; `whale_answer`: theirs, or not. `whale_def`:
 *   the definition as this side has it, each field with who changed it when; `uses`: this side goes by all
 *   of it. `whale_here`: which computer is there and which may step in, `n` later than any before;
 *   `whale_part`: a piece of a run that ended here (its report, outputs and numbers), `whale_got`: taken.
 *   `whale_mind`: what is on its mind. `whale_run`: they pressed Run. `whale_ask`: they lack a variable, by
 *   name; `whale_var`: its value, after a yes, over the live link only and never through the outbox or a
 *   mailbox. `whale_stop`: one of the two ended it.
 */

const id = z.string().regex(/^[\w:.-]{1,80}$/);
const peerId = z.string().regex(/^[\w-]{32}$/);
const role = z.enum(['contribute', 'view']);
const text = (max: number) => z.string().max(max);
/** A repository's https address, or a Plastic project's identity ("plastic:<repository spec>": cm only, never a shell). */
const repoUrl = z.string().regex(/^(?:https:\/\/[\w.~/-]{4,500}|plastic:[\p{L}\p{N}_ .@/:+-]{1,300})$/u);

export const HISTORY_ITEMS = 60;
/** How long each message of a history page may be, for a Mac from before `share.history.long`. */
export const HISTORY_TEXT = 4000;
/** How long it may be for one that takes long messages: a graph or a long answer comes whole (BLG-622). */
export const HISTORY_TEXT_LONG = 60_000;
/** A history page stays under this many bytes, so it fits a link frame and a friend's mailbox. */
export const HISTORY_PAGE_BYTES = 400_000;

/**
 * The newest of `items` that fit one page: at most HISTORY_ITEMS, and under HISTORY_PAGE_BYTES
 * (always at least the newest one). `more`: there are older ones it left out.
 */
export function historyPageOf<T extends { readonly text: string }>(items: readonly T[], maxBytes = HISTORY_PAGE_BYTES): { items: T[]; more: boolean } {
  let bytes = 0;
  let start = items.length;
  while (start > 0 && items.length - start < HISTORY_ITEMS) {
    const size = Buffer.byteLength(JSON.stringify(items[start - 1]));
    if (start < items.length && bytes + size > maxBytes) break;
    bytes += size;
    start -= 1;
  }
  return { items: items.slice(start), more: start > 0 };
}

export const ShareMsg = z.discriminatedUnion('k', [
  z.object({
    k: z.literal('project'),
    id,
    name: text(200),
    icon: z.object({ mime: text(60), data: text(160_000) }).optional(),
    role,
    worktrees: z.array(z.object({ id, name: text(200), branch: text(200).optional(), agent: AgentRef.optional() })).max(200),
    members: z.array(z.object({ peerId, name: text(80), role })).max(100),
    copy: z.object({ url: repoUrl.optional() }).optional(),
    repo: repoUrl.optional(),
    chats: z.literal(true).optional(),
    /** Whether they may fork its worktrees, and with secrets (BLG-1019). An older Mac sends none: working there could fork. */
    forks: z.enum(['none', 'code', 'secrets']).optional(),
    /** A Plastic project (its `repo` is "plastic:<rep>"): the branch its main folder is on, and whether its copies leave the art out. */
    plastic: z.object({ base: z.string().max(250).refine(shareableBranch), codeOnly: z.literal(true).optional() }).optional(),
  }),
  z.object({ k: z.literal('copy_request'), id }),
  z.object({ k: z.literal('copy_ready'), id, share: id, size: z.number().int().min(0) }),
  z.object({ k: z.literal('copy_failed'), id, error: text(300) }),
  z.object({ k: z.literal('fork_request'), ws: id, have: z.array(z.string().regex(/^[0-9a-f]{40}$/)).max(40) }),
  z.object({ k: z.literal('fork_ready'), ws: id, share: id, size: z.number().int().min(0), files: z.number().int().min(0).max(1_000_000).optional() }),
  z.object({ k: z.literal('fork_failed'), ws: id, error: text(300) }),
  z.object({ k: z.literal('fork_taken'), share: id }),
  z.object({ k: z.literal('chat_knock'), id, ws: id, at: z.number().int().min(0).optional() }),
  z.object({ k: z.literal('chat_knock_answer'), id, answer: z.enum(['view', 'contribute', 'no']) }),
  z.object({ k: z.literal('chat_knock_cancel'), id }),
  z.object({ k: z.literal('unshare'), id }),
  z.object({ k: z.literal('leave'), id }),
  z.object({
    k: z.literal('history'),
    ws: id,
    items: z.array(z.object({ from: text(120), text: text(HISTORY_TEXT_LONG), ts: z.number().int().min(0), byAgent: z.boolean() })).max(HISTORY_ITEMS),
    more: z.boolean().optional(),
    before: z.number().int().min(0).optional(),
  }),
  z.object({ k: z.literal('history_request'), ws: id, before: z.number().int().min(0) }),
  z.object({ k: z.literal('body'), b: z.unknown(), as: peerId.optional() }),
  /**
   * `at`: when the owner said it (BLG-1367), so one that arrives late can't undo a newer one. Since
   * BLG-1485 it's the owner's ledger's time for the share, the same from each of their computers.
   */
  z.object({ k: z.literal('folder'), name: z.string().regex(/^[\w.-]{1,64}$/), label: text(200), writable: z.boolean(), active: z.boolean(), sync: z.boolean().optional(), at: z.number().int().min(0).optional() }),
]);
export type ShareMsg = z.infer<typeof ShareMsg>;
/** Anything a `share` frame carries. */
export type AnyShareMsg = ShareMsg | WhaleMsg;

const whaleId = z.string().regex(/^wh_[\w-]{8,40}$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const VarName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const Def = WhaleDefSchema.refine((d) => JSON.stringify(d).length <= WHALE_DEF_MAX, 'Too big');
/** A piece of a run's package, and how many there may be. */
export const WHALE_PIECE = 128 * 1024;
export const WHALE_PIECES = 160;
/** What a trigger saw last, as JSON, at most. */
export const WHALE_CURSOR_MAX = 64 * 1024;
const Cursor = z.unknown().refine((c) => (JSON.stringify(c) ?? '').length <= WHALE_CURSOR_MAX, 'Too big');

export const WhaleMsg = z.discriminatedUnion('k', [
  z.object({ k: z.literal('whale_offer'), id: whaleId, def: Def, stamps: StampsSchema, at: count }),
  /** One to be theirs alone: nothing is linked, and nothing is answered (`share.whale.clone`). */
  z.object({ k: z.literal('whale_clone'), id: whaleId, def: Def, at: count }),
  z.object({ k: z.literal('whale_answer'), id: whaleId, yes: z.boolean() }),
  z.object({ k: z.literal('whale_def'), id: whaleId, def: Def, stamps: StampsSchema, uses: z.boolean() }),
  z.object({
    k: z.literal('whale_here'),
    id: whaleId,
    n: count,
    state: z.enum(['here', 'leaves']),
    /** Answer at once: this side waits for it before it starts anything. */
    asks: z.boolean().optional(),
    /** Nothing else of theirs runs it while they are away (another computer, a factory). */
    alone: z.boolean().optional(),
    /** The home's time zone, and the last word of the home the friend's side has heard. */
    tz: z.string().max(80).refine(isZone, 'Not a time zone').optional(),
    saw: count.optional(),
    going: z.boolean().optional(),
    slot: count.optional(),
    cursor: Cursor.optional(),
    /** It ran, or watched, there while the other was away: slot and cursor are its own. */
    stood: z.boolean().optional(),
    can: z.boolean().optional(),
    lacks: z.array(z.string().max(200)).max(20).optional(),
    left: z.array(Left).max(5).optional(),
    took: z.array(z.string().max(80)).max(50).optional(),
  }),
  z.object({ k: z.literal('whale_part'), id: whaleId, pack: z.string().regex(/^[\w-]{8,40}$/), i: z.number().int().min(0).max(WHALE_PIECES - 1), of: z.number().int().min(1).max(WHALE_PIECES), data: z.string().max(WHALE_PIECE) }),
  z.object({ k: z.literal('whale_got'), id: whaleId, pack: z.string().regex(/^[\w-]{8,40}$/) }),
  z.object({ k: z.literal('whale_mind'), id: whaleId, moments: z.array(Moment).max(20), thoughts: z.array(Thought).max(40) }),
  z.object({ k: z.literal('whale_run'), id: whaleId }),
  z.object({ k: z.literal('whale_ask'), id: whaleId, q: z.string().regex(/^[\w-]{8,40}$/), name: VarName }),
  z.object({ k: z.literal('whale_var'), id: whaleId, q: z.string().regex(/^[\w-]{8,40}$/), value: z.string().max(32_000).optional() }),
  z.object({ k: z.literal('whale_stop'), id: whaleId, why: z.enum(['stopped', 'gone', 'declined']) }),
]);
export type WhaleMsg = z.infer<typeof WhaleMsg>;
export const isWhaleMsg = (m: { readonly k: string }): m is WhaleMsg => m.k.startsWith('whale_');

const frameId = z.string().regex(/^[\w-]{8,40}$/);
export const ShareFrame = z.union([z.object({ f: frameId, m: z.union([ShareMsg, WhaleMsg]) }), z.object({ ack: frameId })]);
export type ShareFrame = z.infer<typeof ShareFrame>;

export function parseShareFrame(raw: unknown): ShareFrame | undefined {
  const parsed = ShareFrame.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}
