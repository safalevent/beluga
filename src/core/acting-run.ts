import { AsyncLocalStorage } from 'node:async_hooks';
import type { RunView } from './chat-links/run-view.js';

/**
 * The run whose tool call is being worked on, on a factory: whom it acts for now, and what it may see.
 * What its tools set going reads it (AgentHost.actsFor). A timer that a tool call started keeps it too, so
 * it is only ever a reason to give a request less access, never more.
 */
export interface ActingRun {
  readonly channel: string;
  /** Undefined: nobody, or no longer one member's. */
  member: string | undefined;
  view?: RunView | undefined;
}

const acting = new AsyncLocalStorage<ActingRun>();

export const asActingRun = <T>(run: ActingRun, work: () => T): T => acting.run(run, work);

export const outsideRun = <T>(work: () => T): T => acting.exit(work);

export const actingRun = (): ActingRun | undefined => acting.getStore();
