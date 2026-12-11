/**
 * The thread offer (BLG-1252). With Agent threads off, a chat in a main folder that needs a change
 * used to move the whole conversation to a new worktree, and few people knew threads existed. Now
 * the first time, Beluga asks you itself, on a card of its own (not an agent's question): a thread
 * (this chat stays, another agent works in a worktree and reports back; it turns Agent threads on),
 * or move this chat (as before; Beluga remembers it and doesn't ask again). Settings › Agent has both.
 */
import type { ClaudeAnswer, ClaudeQuestion } from '../protocol.js';

export type ThreadOffer = 'ask' | 'move';

/** The two answers, as the card's option labels. */
export const OFFER_THREAD = 'Start a thread';
export const OFFER_MOVE = 'Move this chat';

const QUESTION = (project: string): string => `This chat can’t change the main folder of ${project}. Where should the change happen?`;

/** The card: one question, two options, the thread first. */
export function threadOfferQuestion(project: string): ClaudeQuestion {
  return {
    kind: 'question',
    questions: [
      {
        question: QUESTION(project),
        header: 'Beluga',
        multiSelect: false,
        options: [
          { label: OFFER_THREAD, description: 'This chat stays. A new agent makes the change in a worktree and reports back here.' },
          { label: OFFER_MOVE, description: 'This conversation moves to a new worktree and goes on there.' },
        ],
      },
    ],
  };
}

/** What the person picked: `undefined` when they skipped the card or typed something else (then nothing is remembered). */
export function threadOfferPick(answer: ClaudeAnswer): 'thread' | 'move' | undefined {
  if (answer.kind !== 'answers') return undefined;
  // The card has one question, so its one answer is the pick, whatever key the screen sent it under.
  const picked = Object.values(answer.answers)[0]?.trim();
  return picked === OFFER_THREAD ? 'thread' : picked === OFFER_MOVE ? 'move' : undefined;
}

/** Whether to ask: your own run, threads off, and you haven't picked Move before. */
export function offersThread(prefs: { readonly agentThreads: boolean; readonly threadOffer: ThreadOffer }, yours: boolean): boolean {
  return yours && !prefs.agentThreads && prefs.threadOffer === 'ask';
}
