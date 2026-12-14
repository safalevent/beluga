import { z } from 'zod';
import { CHAT_ID } from '../shared/assistant.js';

/**
 * Your Mac's chats (BLG-102, core/assistant): several at once, tabs on the Mac. Which there are
 * and the one open are in the shared state's `assistant`. Browser-safe: zod only.
 */

const chat = z.string().regex(CHAT_ID);

export const ASSISTANT_API = {
  // A new, empty chat after the others, open now → its id.
  'assistant.newChat': { args: z.tuple([]) },
  // Ask about past work (BLG-63): a new read-only chat, open now, whose agent answers the question from your chats with chips → its id.
  'assistant.ask': { args: z.tuple([z.string().trim().min(1).max(2000)]) },
  // An Ask chat's Sources (BLG-64): the chats its answers used, cited first → AskChatSource[] (core/assistant/ask-sources.ts). Read-only.
  'assistant.sources': { args: z.tuple([chat]) },
  // Open one of them (which is open is kept across restarts).
  'assistant.openChat': { args: z.tuple([chat]) },
  // Delete one for good (its run stopped, its messages, its files and its Claude transcript gone; no archive). The last one leaves a fresh chat.
  'assistant.deleteChat': { args: z.tuple([chat]) },
  // A chat's scratch folder (each has its own; none named: the open one's), for the Mac's Scratch tab → { root, dir, files (newest first), total: { files, bytes }, at } (`at`: the folder as a Location, so its files open in the viewer).
  'assistant.scratch': { args: z.tuple([chat.optional()]) },
} as const;
