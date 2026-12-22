import type { AgentRef } from '../../protocol.js';
import type { RunsWith } from '../../shared/factory.js';
import type { Board } from './board.js';
import type { Actor, Assignee, Issue, IssueRunsOn } from './model.js';

/**
 * A board task on any place (BLG-1666): started on one of your computers or a factory you're in,
 * with a model and (on a factory) Runs With, the same way a chat starts there: its project made
 * ready there, a worktree made there with the brief as its first message. The task keeps where it
 * runs (`Issue.runsOn`). Move To takes its worktree there or brings it back (Continue On's move).
 */

/** A place a task can run on, as the place model lists it (src/shared/places.ts). */
export interface TaskPlace {
  readonly id: string;
  readonly name: string;
  readonly kind: 'computer' | 'factory';
  readonly online: boolean;
  readonly factoryId?: string;
}

/** What starting a task there takes. */
export interface AwayStart {
  /** The project here (its id): found there by its origin, or made ready there. */
  readonly project: string;
  readonly name: string;
  readonly prompt: string;
  readonly agent?: AgentRef;
  readonly runsWith?: RunsWith;
}

/** How this daemon reaches places (machines/task-places.ts; tests fake the link). */
export interface TaskPlaces {
  /** `here`, a place by its id or name, or undefined: no such place. */
  resolve(place: string): TaskPlace | 'here' | undefined;
  /** The names task_start and board.start take, for an error that lists them. */
  names(): readonly string[];
  /** What new work on a factory runs with when none is given: its local model called `model` when asked, else your sign-in there, else its own first runner. */
  defaultRunsWith(place: TaskPlace, model?: string): RunsWith | undefined;
  /** The local models a place offers (a factory's model servers); none: it has none. */
  models?(place: TaskPlace): readonly string[];
  /** What work on a factory can run with, by the key an agent names it by; none: not a factory. */
  runsWithChoices?(place: TaskPlace): ReadonlyArray<{ readonly key: string; readonly label: string; readonly runsWith: RunsWith }>;
  /** A worktree made there with the brief as its first message → its id there. */
  start(place: TaskPlace, req: AwayStart): Promise<string>;
  /** Its worktree here moved there (Continue On) → its id there. */
  moveThere(place: TaskPlace, worktree: string, runsWith?: RunsWith): Promise<string>;
  /** Its worktree there brought here (Continue On ▸ This Mac) → its id here. */
  moveHere(place: TaskPlace, worktree: string): Promise<string>;
  /** How a chat's latest turn stands there (BLG-1683: a thread started there). */
  turn?(place: TaskPlace, worktree: string): Promise<{ readonly running: boolean; readonly end?: { readonly at: number; readonly status: string; readonly text: string }; readonly gone?: true }>;
  /** Stop its run there. */
  stopRun?(place: TaskPlace, worktree: string): Promise<void>;
}

export interface TaskPlaceDeps {
  readonly board: Board;
  readonly places: TaskPlaces;
  readonly by: Actor;
  readonly me: Assignee;
  readonly now: () => number;
}

/** The place `want` names, or a plain error listing the places there are. */
export function needPlace(places: TaskPlaces, want: string): TaskPlace | 'here' {
  const at = places.resolve(want);
  if (at) return at;
  throw new Error(`There is no place called ${want}. Places: ${places.names().join(', ')}.`);
}

/** The Runs With an agent named for a factory (its key, label or local model), or a plain error listing the choices. */
export function needRunsWith(places: TaskPlaces, place: TaskPlace, want: string): RunsWith {
  if (place.kind !== 'factory') throw new Error(`${place.name} is one of your computers: runs_with is only for a factory. Leave it out.`);
  const w = want.trim().toLowerCase();
  const choices = places.runsWithChoices?.(place) ?? [];
  const found = choices.find((c) => c.key.toLowerCase() === w) ?? choices.find((c) => c.label.toLowerCase() === w || (c.runsWith.kind === 'local' && c.runsWith.model.toLowerCase() === w));
  if (found) return found.runsWith;
  throw new Error(`${place.name} can’t run it with ${want}. Choices there: ${choices.map((c) => `${c.key} (${c.label})`).join(', ') || 'none yet: sign in to an agent there, or ask its admin to add one'}.`);
}

/**
 * The model it runs: a local model there, else the agent's own. A model asked for that a local
 * model would run but isn't there is a plain error listing the ones there are.
 */
export function checkModel(places: TaskPlaces, place: TaskPlace, agent: AgentRef | undefined, runsWith: RunsWith | undefined): string | undefined {
  const asked = agent?.model;
  if (runsWith?.kind === 'local') {
    if (asked && asked !== runsWith.model) {
      const offered = places.models?.(place) ?? [];
      throw new Error(`${place.name} has no model called ${asked}. Models there: ${offered.length ? offered.join(', ') : 'none of its own'}${place.kind === 'factory' ? ', or an agent you signed in to there' : ''}.`);
    }
    return runsWith.model;
  }
  return asked;
}

/**
 * Start `issue` on `place` with `req`'s brief, agent and Runs With (a factory's default when none
 * is given). The task goes In Progress, yours, and keeps where it runs. → its worktree's id there.
 */
export async function startAway(d: TaskPlaceDeps, issue: Issue, place: TaskPlace, req: AwayStart): Promise<string> {
  if (!place.online) throw new Error(`${place.name} is offline now. Start ${issue.key} here, or again when ${place.name} is back.`);
  const runsWith = place.kind === 'factory' ? req.runsWith ?? d.places.defaultRunsWith(place, req.agent?.model) : undefined;
  const model = checkModel(d.places, place, req.agent, runsWith);
  const { runsWith: _given, ...rest } = req;
  const worktree = await d.places.start(place, { ...rest, ...(runsWith ? { runsWith } : {}) });
  const runsOn: IssueRunsOn = { place: place.id, name: place.name, kind: place.kind, worktree, ...(model ? { model } : {}), ...(runsWith ? { runsWith } : {}), state: 'working', at: d.now() };
  d.board.setRunsOn(issue.id, runsOn, d.by, `started on ${place.name}${model ? ` with ${model}` : ''}`);
  const now = d.board.need(issue.id);
  const patch = { ...(now.status === 'backlog' || now.status === 'todo' ? { status: 'in_progress' as const } : {}), ...(!now.assignee && !now.plan ? { assignee: d.me } : {}) };
  if (Object.keys(patch).length) d.board.update(issue.id, patch, d.by);
  return worktree;
}

/**
 * Move To (BLG-1666): the task's worktree goes to `to` (a place, or `here`), with its branch,
 * changes not committed and conversation. Here → there, there → here; there → another place goes
 * through here. `here` is this computer's worktree id when it is here; `runsWith` is what it runs
 * with on a factory (none: your default there). → where it is now, in words.
 */
export async function moveTask(d: TaskPlaceDeps, issue: Issue, to: TaskPlace | 'here', here: string | undefined, link: (worktree: string) => void, asked?: RunsWith): Promise<string> {
  const from = issue.runsOn;
  if (to === 'here') {
    if (!from?.worktree) return `${issue.key} is here already`;
    const place = d.places.resolve(from.place);
    if (!place || place === 'here') throw new Error(`${from.name} isn’t one of your places any more, so ${issue.key} can’t come back from it`);
    if (!place.online) throw new Error(`${place.name} is offline now. Bring ${issue.key} back when it is back.`);
    d.board.setRunsOn(issue.id, { ...from, state: 'moving', at: d.now() }, d.by);
    try {
      const id = await d.places.moveHere(place, from.worktree);
      link(id);
      d.board.setRunsOn(issue.id, undefined, d.by, `moved here from ${place.name}`);
      return `${issue.key} is here now`;
    } catch (err) {
      d.board.setRunsOn(issue.id, from, d.by);
      throw err;
    }
  }
  if (from?.place === to.id) return `${issue.key} runs on ${to.name} already`;
  if (!to.online) throw new Error(`${to.name} is offline now. Move ${issue.key} when it is back.`);
  // There → another place: it comes here first.
  let worktree = here;
  if (from) {
    await moveTask(d, d.board.need(issue.id), 'here', undefined, (id) => {
      worktree = id;
      link(id);
    });
  }
  if (!worktree) throw new Error(`${issue.key} has no worktree to move: Start it on ${to.name} instead`);
  // Your own sign-in goes along from another factory; that factory's runners don't.
  const kept = from?.runsWith?.kind === 'mine' ? from.runsWith : undefined;
  const runsWith = to.kind === 'factory' ? asked ?? kept ?? d.places.defaultRunsWith(to) : undefined;
  // A local model is what it runs; one it ran on another factory stays there.
  const model = runsWith?.kind === 'local' ? runsWith.model : from?.runsWith?.kind === 'local' ? undefined : from?.model;
  const moving: IssueRunsOn = { place: to.id, name: to.name, kind: to.kind, ...(model ? { model } : {}), ...(runsWith ? { runsWith } : {}), state: 'moving', at: d.now() };
  d.board.setRunsOn(issue.id, moving, d.by);
  try {
    const there = await d.places.moveThere(to, worktree, runsWith);
    d.board.setRunsOn(issue.id, { ...moving, worktree: there, state: 'working', at: d.now() }, d.by, `moved to ${to.name}`);
    return `${issue.key} runs on ${to.name} now`;
  } catch (err) {
    d.board.setRunsOn(issue.id, undefined, d.by);
    throw err;
  }
}
