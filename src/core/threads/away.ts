import type { ThreadStartInput } from '../../agent/types.js';
import type { AgentRef } from '../../protocol.js';
import { type LogItem, isRunning } from '../store.js';
import { checkModel, needPlace, type TaskPlace, type TaskPlaces } from '../board/task-places.js';
import type { AwayThread } from '../../shared/threads.js';
import { randomUUID } from 'node:crypto';

/**
 * A thread on another place (BLG-1667): "this thread starts on lucebox, with Qwen". It starts there
 * the way a chat or a board task does (the place model and TaskPlaces: the project made ready there,
 * a worktree with the task as its first message, the model and, on a factory, Runs With). An
 * offline place or a model that isn't there is a plain error that lists what there is.
 */

export type { AwayThread } from '../../shared/threads.js';

/** What a turn of a sentinel's nobody asked for gets when it names another place: what runs there can't be told from your own work there. */
export const HERE_ONLY = 'Nobody asked for this turn, so it starts work on this computer only: leave place out. The user can ask for another computer or a factory in the chat';

/** Whether a place asked for is another one than this computer. */
export const elsewhere = (place: string | undefined): boolean => Boolean(place?.trim()) && place!.trim().toLowerCase() !== 'here';

/** The place a thread_start asks for: none or `here` → undefined (it runs here). */
export function awayPlace(places: TaskPlaces | undefined, input: Pick<ThreadStartInput, 'place'>): TaskPlace | undefined {
  const want = input.place?.trim();
  if (!want || !elsewhere(want)) return undefined;
  if (!places) throw new Error('A thread on another computer or a factory needs the Beluga app with your computers or a factory.');
  const at = needPlace(places, want);
  return at === 'here' ? undefined : at;
}

export interface AwayStartInput {
  readonly parent: string;
  /** The task, as the parent gave it (the record keeps it). */
  readonly task: string;
  readonly projectId: string;
  readonly title: string;
  readonly prompt: string;
  readonly agent?: AgentRef;
  readonly readOnly: boolean;
}

/** Start the thread on `place` → what it is now, kept by the caller. */
export async function startAwayThread(places: TaskPlaces, place: TaskPlace, input: AwayStartInput, now = Date.now()): Promise<AwayThread> {
  if (input.readOnly) throw new Error(`A read-only thread runs here. Leave out place, or use where "worktree" to start it on ${place.name}.`);
  if (!place.online) throw new Error(`${place.name} is offline now. Places: ${places.names().join(', ')}. Start it here, or again when ${place.name} is back.`);
  const runsWith = place.kind === 'factory' ? places.defaultRunsWith(place, input.agent?.model) : undefined;
  const model = checkModel(places, place, input.agent, runsWith);
  const worktree = await places.start(place, { project: input.projectId, name: input.title, prompt: input.prompt, ...(input.agent ? { agent: input.agent } : {}), ...(runsWith ? { runsWith } : {}) });
  return { id: `away:${randomUUID()}`, parent: input.parent, place: place.id, placeName: place.name, worktree, title: input.title, task: input.task, ...(input.agent ? { agent: input.agent.label } : {}), ...(model ? { model } : {}), startedAt: now, state: 'running' };
}

/** What thread_start says about a thread started elsewhere. */
export const awayStartedWords = (t: AwayThread): string =>
  `Started the thread on ${t.placeName}${t.model ? ` with ${t.model}` : ''}, in its worktree ${t.worktree} there. Its id here is "${t.id}". Its result comes back to this chat when its turn ends there, as a local thread's does. You can end your turn now.`;

/** thread_status's lines for the threads started elsewhere from this chat. */
export const awayStatusLines = (list: readonly AwayThread[]): string[] => list.map((t) => `- "${t.id}" on ${t.placeName}: "${t.title}"${t.model ? ` (${t.model})` : ''}, ${t.state}${t.stopped ? ', stopped' : ''}, worktree ${t.worktree} there`);

/** How a chat's latest turn stands there (threads.turn), for the computer that started it (BLG-1683). */
export interface AwayTurn {
  /** Its agent is at work or waits for someone now. */
  readonly running: boolean;
  /** Its latest turn that ended: when, its event (done, error, denied) and its text. */
  readonly end?: { readonly at: number; readonly status: string; readonly text: string };
  /** There's no such chat there any more. */
  readonly gone?: true;
}

/** The latest ended agent card in `channel` among `items` (newest last). */
export function lastEnd(items: readonly LogItem[], channel: string): AwayTurn['end'] {
  for (let i = items.length - 1; i >= 0; i--) {
    const l = items[i]!;
    if (l.type === 'agent' && l.channel === channel && !isRunning(l.status)) return { at: l.endTs ?? l.ts, status: l.status, text: l.text };
  }
  return undefined;
}
