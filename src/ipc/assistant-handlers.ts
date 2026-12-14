import { assistantOf } from '../core/assistant/registry.js';
import { SOURCE_TOOLS, askChatSources } from '../core/assistant/ask-sources.js';
import type { AskStep } from '../shared/ask-sources.js';
import type { MacAssistant } from '../core/assistant/assistant.js';
import { busyChannels } from '../core/board/work.js';
import type { Session } from '../core/session.js';
import { ASSISTANT_TITLE, assistantChannel } from '../shared/assistant.js';
import type { Args, Method } from './api.js';

/** What each `assistant.*` method does (see assistant-api.ts). */

type AssistantMethod = Extract<Method, `assistant.${string}`>;
type AssistantHandlers = { readonly [M in AssistantMethod]: (s: Session, ...args: Args<M>) => unknown };

const mac = (s: Session): MacAssistant => {
  const a = assistantOf(s);
  if (!a) throw new Error(`${ASSISTANT_TITLE}’s assistant needs the Beluga app`);
  return a;
};

export const ASSISTANT_HANDLERS = {
  // Your chats are in Chats (the `yourMacInChats` proposal): an older phone's new Your Mac chat is a plain chat, by a name it knows.
  'assistant.newChat': async (s) => {
    if (!s.store.getState().prefs.yourMacInChats) return mac(s).newChat();
    const ws = await s.workspaces?.newChat('chats', 'From my phone', undefined, { quiet: true });
    if (!ws) throw new Error('Couldn’t start the chat');
    return mac(s).alias(ws.id);
  },
  'assistant.ask': (s, question) => {
    const id = mac(s).newChat({ ask: true });
    // The question is the chat's first message, so it is its title too.
    if (s.askOwnClaude(question, assistantChannel(id)) === undefined) throw new Error('Your agent couldn’t be asked there');
    return id;
  },
  'assistant.sources': (s, id) => {
    const channel = assistantChannel(id);
    // Each card's chat steps in detail (search_chats and read_chat: what the answer used).
    const stepsOf = (itemId: string): AskStep[] =>
      s.host
        .stepsFor(channel, itemId)
        .steps.filter((st) => st.tool && SOURCE_TOOLS.has(st.tool))
        .flatMap((st) => s.host.stepFor(channel, itemId, st.id) ?? []);
    return askChatSources(s.store.getState(), channel, stepsOf);
  },
  'assistant.openChat': (s, id) => mac(s).openChat(id),
  'assistant.deleteChat': async (s, id) => {
    const a = mac(s);
    const channel = assistantChannel(id);
    // Its Claude stops first: nothing it says after lands anywhere.
    if (busyChannels(s.store.getState().log).has(channel)) s.host.stopRun(channel);
    s.host.forgetContext(channel);
    await a.deleteChat(id);
  },
  'assistant.scratch': async (s, chat) => {
    const listing = await mac(s).scratch(chat);
    // Its files open in the viewer from where its folder is shared (else a private share of it, only yours).
    return { ...listing, at: s.localLocation(listing.root, true) };
  },
} satisfies AssistantHandlers;
