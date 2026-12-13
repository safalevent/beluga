import { ASSISTANT_TITLE, isAssistant } from '../../shared/assistant.js';
import { type AskSource, type AskStep, askSources } from '../../shared/ask-sources.js';
import { parseChatRef } from '../../shared/chat-ref.js';
import type { DomainState } from '../store.js';

/** One source of an Ask chat as the Sources tab shows it: where the chat is, too. */
export type AskChatSource = AskSource & { readonly project?: string };

/** The tools whose steps say what an Ask chat used. */
export const SOURCE_TOOLS = new Set(['mcp__beluga_chats__search_chats', 'mcp__beluga_chats__read_chat']);

/**
 * The Sources of one Ask chat (BLG-64): its runs, oldest first, each with its answer so far and
 * its chat steps (`stepsOf`: the steps of one card, in detail), and each source's project.
 */
export function askChatSources(state: Pick<DomainState, 'log' | 'projects'>, channel: string, stepsOf: (itemId: string) => readonly AskStep[]): AskChatSource[] {
  const turns = state.log.filter((l) => l.channel === channel && l.type === 'agent').map((l) => ({ answer: l.type === 'agent' ? (l.text ?? '') : '', steps: stepsOf(l.id) }));
  return askSources(turns).map((s) => {
    const project = projectOf(state, s.ref);
    return project ? { ...s, project } : s;
  });
}

function projectOf(state: Pick<DomainState, 'projects'>, ref: string): string | undefined {
  const channel = parseChatRef(ref)?.channel;
  if (!channel) return undefined;
  if (isAssistant(channel)) return ASSISTANT_TITLE;
  const id = channel.startsWith('ws:') ? channel.slice(3) : undefined;
  return id ? state.projects.find((p) => p.workspaces.some((w) => w.id === id))?.name : undefined;
}
