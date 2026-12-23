import type { z } from 'zod';
import type { ChatTools } from '../../agent/types.js';
import { chatLink, formatChatRef, parseChatRef } from '../../shared/chat-ref.js';
import { FactoryChatHits, FactoryChatPage, FactoryChatRows } from '../../shared/factory-chats.js';
import { type ChatToolsDeps, DEFAULT_CHATS, DEFAULT_FOUND, type LocalChatTools, MAX_FOUND, MAX_ITEMS, chatHits, chatRows, dataBlock, refOf } from './transcript.js';

/**
 * The chats of the factories you're in, for your own agent's chat tools. The factory holds them and
 * decides who reads and writes (factory/chats-here.ts): nothing is decided here, only asked. A ref
 * names a factory's chat as any other: its owner is the factory's own peer id.
 */

/** 'older': its Beluga has no chat tools for its members. */
export type FactoryPlaceState = 'online' | 'offline' | 'older';

export interface FactoryPlace {
  readonly id: string;
  /** Its peer id: the owner in its chats' refs. */
  readonly owner: string;
  readonly name: string;
  readonly state: FactoryPlaceState;
}

export type FactoryChatMethod = `factory.chats.${'list' | 'read' | 'search' | 'send' | 'wait'}`;

/** How this daemon reaches the factories (factory/chats-there.ts). */
export interface FactoryChats {
  readonly places: () => readonly FactoryPlace[];
  /** One call there, as you, its answer checked. Throws a FactoryChatError. */
  readonly call: <S extends z.ZodType>(place: FactoryPlace, method: FactoryChatMethod, args: readonly unknown[], answer: S, timeoutMs?: number) => Promise<z.infer<S>>;
}

const LATER = 'Not sent: do not send it again in this turn.';
const STOP = 'Not sent, and a retry is refused too: do not send it again, end your turn now and tell your user.';
const WORDS: Readonly<Record<string, (name: string) => string>> = {
  not_found: (name) => `no such chat on ${name}, or your user cannot see it.`,
  view_only: (name) => `your user can read that chat on ${name}, but not write in it. Nothing was sent. Its owner can let them in: tell your user to click Knock on it.`,
  names_hidden: (name) => `the message names a chat or worktree on ${name} by its id, and your user cannot work on one with that id there. Nothing was sent. Leave the id out and send it again.`,
  offline: (name) => `${name} is offline or cannot be reached. Nothing was sent and nothing was queued. Try again later.`,
  factory_older: (name) => `${name} runs an older Beluga that has no chat tools for its members. Nothing was sent. An admin of ${name} must update Beluga there. Tell your user.`,
  not_a_member: (name) => `your user is not a member of ${name} any more.`,
  unreadable: (name) => `${name} gave an answer that this Beluga cannot read. One of the two needs a Beluga update. Tell your user.`,
  chat_archived: (name) => `that chat on ${name} is archived, and ${name} did not bring it back for your user. Nothing was sent. Tell your user.`,
  chat_loading: (name) => `${name} is still loading its projects. Nothing was sent. Try again in a minute.`,
  terminal_driving: (name) => `a terminal on ${name} is driving that chat, so it takes no message now. Nothing was sent.`,
  not_delivered: (name) => `that chat on ${name} did not take the message.`,
  hop_limit: (name) => `too many agents in a row passed this on (${name} counts them too). ${STOP}`,
  chain_limit: (name) => `this chain has sent too many messages to ${name}. ${STOP}`,
  target_rate: (name) => `that chat on ${name} got too many messages in a short time. ${STOP}`,
  pair_rate: (name) => `your user's agents sent that chat on ${name} too many messages in a short time. ${LATER}`,
  queue_full: (name) => `too many messages wait at that chat on ${name} already. ${LATER}`,
};

/** Why a factory's chat was not reached. */
export class FactoryChatError extends Error {
  /** False: the factory gave no answer, so what was asked can have been done there. */
  readonly sure: boolean;

  constructor(
    readonly code: string,
    place: Pick<FactoryPlace, 'name'>,
    retryAt?: number,
    /** Words that are not Beluga's for a code: the link's, when no answer came, or the factory's own. */
    own: { readonly unanswered?: string; readonly said?: string } = {},
  ) {
    const words = own.unanswered !== undefined ? `${place.name} did not answer: ${own.unanswered}` : own.said !== undefined ? `${place.name} said no: ${own.said}` : (WORDS[code]?.(place.name) ?? `${place.name} refused it. Tell your user.`);
    super(`${code}: ${words}${retryAt === undefined || words.endsWith(STOP) ? '' : ` Try again after ${new Date(retryAt).toISOString()}, in a later turn.`}`);
    this.sure = own.unanswered === undefined;
  }
}

/** The factory and channel a ref names; undefined: the ref is no factory's. */
export function factoryAt(factories: FactoryChats, ref: string): { readonly place: FactoryPlace; readonly channel: string } | undefined {
  const parsed = parseChatRef(ref);
  const place = parsed && factories.places().find((p) => p.owner === parsed.owner);
  return place && { place, channel: parsed.channel };
}

/** Refused before anything goes out: a factory that can't be reached, or can't do it. */
export function needReady(place: FactoryPlace): void {
  if (place.state !== 'online') throw new FactoryChatError(place.state === 'offline' ? 'offline' : 'factory_older', place);
}

/** The local tools, with the factories' chats beside the local ones. In no factory: the local tools as they are. */
export function withFactoryChats(local: LocalChatTools, deps: ChatToolsDeps, factories: FactoryChats): ChatTools {
  /** Each factory's answer, and which gave none: one that is away never hides the rest. */
  const askAll = async <S extends z.ZodType>(method: FactoryChatMethod, args: readonly unknown[], answer: S) => {
    const all = await Promise.all(
      factories.places().map(async (place) => {
        try {
          needReady(place);
          return { place, value: await factories.call(place, method, args, answer) };
        } catch (err) {
          return { place, why: err instanceof Error ? err.message : String(err) };
        }
      }),
    );
    const notRead = all.flatMap((a) => ('why' in a ? [{ factory: a.place.name, why: a.why }] : []));
    return { read: all.flatMap((a) => ('why' in a ? [] : [a])), notRead: notRead.length ? { notRead } : {} };
  };
  return {
    ...local,
    list: (opts) => {
      if (!factories.places().length) return local.list(opts);
      return askAll('factory.chats.list', [opts], FactoryChatRows).then(({ read, notRead }) => {
        const there = read.flatMap(({ place, value }) => value.chats.map((c) => named(place, c)));
        const chats = [...chatRows(deps, opts), ...there].sort((a, b) => b.lastActivity.localeCompare(a.lastActivity)).slice(0, Math.min(opts.limit ?? DEFAULT_CHATS, MAX_ITEMS));
        return dataBlock({ chats, ...notRead });
      });
    },
    read: (text, opts) => {
      const at = factoryAt(factories, refOf(text));
      if (!at) return local.read(text, opts);
      return (async () => {
        needReady(at.place);
        const page = await factories.call(at.place, 'factory.chats.read', [at.channel, opts], FactoryChatPage);
        return dataBlock({ ref: formatChatRef({ owner: at.place.owner, channel: at.channel }), factory: at.place.name, view: opts.view ?? 'messages', source: 'factory', ...page });
      })();
    },
    search: (query, opts) => {
      if (!factories.places().length) return local.search(query, opts);
      return askAll('factory.chats.search', [query, opts], FactoryChatHits).then(({ read, notRead }) => {
        // Each place ranks its own chats by its own words, so the ranks can't be compared: the best of each first.
        const lists = [chatHits(deps, query, opts), ...read.map(({ place, value }) => value.chats.map((c) => named(place, c)))];
        const longest = Math.max(...lists.map((l) => l.length));
        const chats = Array.from({ length: longest }, (_, i) => lists.flatMap((l) => (l[i] ? [l[i]] : []))).flat();
        return dataBlock({ query, chats: chats.slice(0, Math.min(opts.limit ?? DEFAULT_FOUND, MAX_FOUND)), ...notRead });
      });
    },
  };
}

/** A chat as a factory answered it, with its ref and the factory's name. */
function named<C extends { readonly channel: string }>(place: FactoryPlace, { channel, ...chat }: C) {
  const at = { owner: place.owner, channel };
  return { ref: formatChatRef(at), link: chatLink(at), factory: place.name, ...chat };
}
