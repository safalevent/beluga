import type { AgentRef } from '../protocol.js';
import { resetWords } from './run-failure.js';

/**
 * Opus at Fable's limit: on a plan that includes Fable, Fable has a weekly limit of its own. With
 * Settings › Agent › Usage limits › Continue on Opus turned on (off by default), a run of Claude's
 * that Fable's own limit stops goes on with Opus, on the same sign-in and in the same conversation,
 * until that limit resets (agent/runtime/claude/fable-limit.ts). A limit for every model still waits
 * (shared/auto-continue.ts). The pick stays Fable; the screens read here who answers. Browser-safe.
 */

/** Claude Code's alias for the current Opus. */
export const STAND_IN_MODEL = 'opus';

/** Any Fable: the alias, a version's id, or the name Anthropic gives its window ("Fable weekly"). */
export const isFable = (model: string | undefined): boolean => /fable/i.test(model ?? '');

/** The agent a card names: the one picked, with the model that answers for Fable now (`standIn`). */
export const answeredBy = (agent: AgentRef, standIn: string | undefined): AgentRef => (standIn && isFable(agent.model) ? { ...agent, model: standIn } : agent);

/** The line in the chat. `resetsAt`: when the limit said it resets. */
export const standInLine = (resetsAt?: number, now = Date.now()): string => `Fable reached its usage limit. Opus continues in this chat${resetsAt ? ` until Fable’s limit resets at ${resetWords(resetsAt, now)}` : ''}.`;

/** Whether Opus answers in a conversation that picked `picked` (`standIn`: until when its last run said so, core/context-log.ts). */
export const opusStandsIn = (on: boolean, picked: string | undefined, standIn: number | undefined, now = Date.now()): boolean => on && isFable(picked) && (standIn ?? 0) > now;
