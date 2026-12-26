import { ChatRefused, type MemberDelivery } from '../core/chat-links/service.js';
import { PRIVATE_TITLE } from '../core/chat-links/private-title.js';
import { type ChatToolsDeps, chatHits, chatPage, chatRows } from '../core/chat-links/transcript.js';
import { currentAsker } from '../core/client-context.js';
import type { Session } from '../core/session.js';
import type { DomainState } from '../core/store.js';
import { formatChatRef, parseChatRef } from '../shared/chat-ref.js';
import type { FactoryChatHits, FactoryChatOutcome, FactoryChatPage, FactoryChatRead, FactoryChatRows, FactoryChatSend, FactoryChatSent } from '../shared/factory-chats.js';
import type { Workspace } from '../workspaces/types.js';
import { NOT_HERE, stateForMember } from './access.js';
import { type FactoryExtension, type MemberPolicy, attachFactoryExtension, memberPolicyOf } from './host.js';
import { veilOf } from './private-items.js';
import { noteTurnBy } from './turns.js';

/**
 * A factory's chats for its members' own agents (`factory.chats.*`). Who asks comes from their
 * link. They find and read what their app is sent (stateForMember), and write where their app may
 * send a message (the rule of `session.submit`): no rule of its own here.
 */

type ChatsSession = Pick<Session, 'store' | 'host' | 'selfId'> & Partial<Pick<Session, 'workspaces'>>;

const WS = 'ws:';
const PREFIX = 'factory.chats.';

/** This factory answers its members' chat tools, and its view says so. */
export function serveFactoryChats(session: ChatsSession): void {
  const calls = factoryChatCalls(session);
  attachFactoryExtension(
    session,
    {
      handles: (method) => method.startsWith(PREFIX),
      call: (method, [, ...args]) => calls[method.slice(PREFIX.length) as keyof typeof calls](...(args as [never, never])),
      view: (view) => ({ ...view, chats: true }),
    } satisfies FactoryExtension,
    'chats',
  );
}

function factoryChatCalls(session: ChatsSession) {
  const self = (): string => session.selfId;
  const workspace = (id: string): Workspace | undefined => session.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);

  /** The member who asks, and the factory as their app is sent it. */
  const asking = () => {
    const by = currentAsker();
    const policy = memberPolicyOf(session);
    if (by?.kind !== 'member' || !policy) throw new Error('A factory’s chats are for its members’ own agents.');
    const state = (): DomainState => stateForMember(session.store.getState(), policy.hidden(by.id));
    const may = (method: string, args: readonly unknown[]): boolean => policy.refuses(by.id, method, args) === undefined;
    const canSend = (channel: string): boolean => may('session.submit', ['', { channel }]);
    const deps: ChatToolsDeps = {
      state,
      requester: self(),
      chain: () => ({ chainId: 'read', hop: 0 }),
      load: (channel) => void session.workspaces?.ensureLoaded(channel.slice(WS.length)),
      // Read from disk, so not yet as their app is sent it: a search must not match what it would leave out.
      history: (channel) => veilOf(session.store.getState(), policy.hidden(by.id)).cleanOnce(session.workspaces?.savedHistory(channel.slice(WS.length)) ?? []),
      only: (channel) => channel.startsWith(WS) && !isRunCopy(workspace(channel.slice(WS.length))),
    };
    return { member: { id: by.id, name: by.name }, policy, may, canSend, deps };
  };

  /** Throws the one answer for a chat that isn't there and for one the member may not see. */
  const seen = (state: DomainState, channel: string): Workspace => {
    const w = state.projects.flatMap((p) => p.workspaces).find((x) => `${WS}${x.id}` === channel);
    if (!w || w.kind === 'main') throw new Error(NOT_HERE);
    return w;
  };

  /** A chat as the member's side gets it: named by its channel, as that side makes the ref. */
  const shown = <R extends { readonly ref: string }>(row: R, canSend: (channel: string) => boolean) => {
    const { ref, link: _link, ...rest } = row as R & { readonly link?: string };
    const { channel } = parseChatRef(ref)!;
    return { channel, ...rest, canSend: canSend(channel) };
  };

  return {
    list: (opts: Parameters<typeof chatRows>[1]): FactoryChatRows => {
      const { deps, canSend } = asking();
      return { chats: chatRows(deps, opts).map((r) => shown(r, canSend)) };
    },

    search: (query: string, opts: Parameters<typeof chatHits>[2]): FactoryChatHits => {
      const { deps, canSend } = asking();
      return { chats: chatHits(deps, query, opts).map((r) => shown(r, canSend)) } as FactoryChatHits;
    },

    read: (channel: string, opts: FactoryChatReadOpts): FactoryChatPage => {
      const { deps } = asking();
      seen(deps.state(), channel);
      // Each chat they may see, also one that a list leaves out.
      const { only: _listed, ...all } = deps;
      const { title, total, items, next } = chatPage(all, formatChatRef({ owner: self(), channel }) ?? '', opts);
      return { ...(title ? { title } : {}), total, items, ...(next ? { next } : {}) };
    },

    send: async (ask: FactoryChatSend): Promise<FactoryChatSent> => {
      const { member, policy, may, canSend, deps } = asking();
      const w = seen(deps.state(), ask.channel);
      // A worktree a chat works in talks in that chat: what they may do there decides.
      const id = session.workspaces?.conversationOf(w.id)?.id ?? w.id;
      const channel = `${WS}${id}`;
      seen(deps.state(), channel);
      if (!canSend(channel)) return { refused: 'view_only' };
      const owned = policy.owned?.(id);
      const alone = owned !== undefined && owned.owner === member.id && owned.access !== 'open' && !owned.letIn.length;
      // Others read this chat too (an admin reads each one): what the member's own chat is called stays theirs.
      const theirsOnly = alone && owned.access === 'private' && policy.admins().every((a) => a === member.id);
      const title = theirsOnly ? ask.from.title : PRIVATE_TITLE;
      // Beluga writes out the ids that a message names (its worktrees' names and folders): only what the app would take from them.
      if (!may('session.submit', [`${ask.text}\n${title}\n${ask.from.agent.label}`, { channel }])) return { refused: 'names_hidden' };
      const delivery: MemberDelivery = {
        member,
        requestId: ask.id,
        channel,
        text: ask.text,
        steer: ask.steer === true,
        from: { ...ask.from, ref: `${member.id}/${ask.from.channel}`, title },
        replyWanted: ask.replyWanted === true,
        own: alone,
        mayRestore: may('workspaces.restore', [id]),
        // Before its turn can start: nothing in that turn passes for the member's own hand.
        onAccepted: () => noteTurnBy(session, channel, true),
      };
      try {
        const { delivery: how } = await session.host.chatSends.deliverFromMember(delivery);
        return { delivery: how };
      } catch (err) {
        if (!(err instanceof ChatRefused)) throw err;
        return { refused: err.code, ...(err.retryAt !== undefined ? { retryAt: err.retryAt } : {}) };
      }
    },

    wait: async (id: string, ms: number): Promise<FactoryChatOutcome> => {
      const { member } = asking();
      const sends = session.host.chatSends;
      const sent = sends.fromMember(member.id, id);
      if (!sent) return { state: 'unknown' };
      const outcome = await sends.outcome(sent.messageId, ms, new AbortController().signal);
      // Asked again after the wait: they can have lost sight of the chat meanwhile.
      seen(asking().deps.state(), sent.channel);
      return outcome;
    },
  };
}

type FactoryChatReadOpts = Parameters<typeof chatPage>[2] & import('zod').infer<typeof FactoryChatRead>;

/** A copy that only ran a command, unless it was kept: no list shows it. */
const isRunCopy = (w: Workspace | undefined): boolean => Boolean(w?.runCopy) && !w?.kept;
