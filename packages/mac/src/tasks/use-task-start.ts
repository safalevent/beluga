import type { Issue } from '@beluga/core/board/model.js';
import type { AgentRef } from '@beluga/protocol.js';
import { agentName } from '@beluga/shared/agent-label.js';
import { MODE_INFO, type ComposeMode } from '../chat/compose-mode.js';
import { useStartWith } from '../components/agent-options.js';
import type { IconName } from '../components/Icon.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { useMyAgent } from '../lib/agent-words.js';
import { useApp } from '../lib/beluga.js';
import { useTaskActions } from './use-tasks.js';
import type { Place } from '@beluga/shared/places.js';
import { usePlaces } from '../machines/places.js';
import { currentFactories } from '../factory/join/factories.js';
import { runsWithFor } from '../factory/item/runs-with-pick.js';
import { placeOpts, startPlace } from './task-place-model.js';

/** board.start's place and Runs With for `place` (BLG-1666): your Runs With pick on a factory. */
export const startOptsOn = (place: Place | undefined): ReturnType<typeof placeOpts> =>
  placeOpts(place, (id) => {
    const f = currentFactories().find((x) => x.id === id);
    return f ? runsWithFor(f) : undefined;
  });

/** How a started task's agent takes its brief, besides acting at once: Plan First, or Advanced Planning. */
export type StartMode = Exclude<ComposeMode, 'act'>;

/** Who starts a task, and how (see useTaskStart). */
export interface TaskStart {
  /** The agent the main Start uses, in words: "Codex", "your agent". */
  readonly who: string;
  /** Start it in a new worktree with `agent` this once (none: the default), planning first with `mode`, on `place` (none: Start's place). → what act() gave back. */
  readonly start: (agent?: AgentRef, mode?: StartMode, place?: Place) => Promise<unknown>;
  /** Where Start runs it (BLG-1666): Run New Work On's place; none: here. */
  readonly place: Place | undefined;
  /** Runs on ▸ rows: This Mac, your computers and factories, Start's place checked. */
  readonly placeItems: (pick: (place: Place) => void) => ActionItem[];
  /** Start with ▸ rows for every agent, the default checked; `pick` gets the agent to start with (none: the default). */
  readonly items: (pick: (agent: AgentRef | undefined) => void) => ActionItem[];
  /** Plan First and Advanced Planning rows (the latter only where a plan can be made); `pick` gets the mode. */
  readonly modes: (pick: (mode: StartMode) => void) => ActionItem[];
}

/**
 * Who starts a task (BLG-506): its own agent, else its plan's, else yours. The main Start uses
 * that one; Start with ▸ another, for this start only (the task's own agent stays as it is).
 */
export function useTaskStart(issue: Issue): TaskStart {
  const { api, act } = useTaskActions();
  const planAgent = useApp((s) => (issue.plan ? s.plans.plans.find((p) => p.id === issue.plan!.id)?.agent : undefined));
  const plansOn = useApp((s) => s.plans.enabled);
  const mine = useMyAgent();
  const startWith = useStartWith(issue.projectId);
  const own = issue.agent ?? planAgent;
  const places = usePlaces();
  const runOn = useApp((st) => st.prefs.runOn);
  const place = startPlace(runOn, places);
  const start = (agent?: AgentRef, mode?: StartMode, on?: Place): Promise<unknown> => {
    const who = agent ?? own;
    const where = on ?? place;
    return act(() => api.start(issue.id, { claude: true, ...(who ? { agent: who } : {}), ...(mode ? { mode } : {}), ...startOptsOn(where) }));
  };
  const placeItems = (pick: (p: Place) => void): ActionItem[] =>
    places.map((p) => ({ label: `Start on ${p.name}`, icon: p.kind === 'factory' ? ('factory' as const) : ('laptop' as const), checked: p.kind === 'here' ? !place : place?.id === p.id, disabled: !p.online, ...(p.online ? {} : { hint: 'Offline now' }), onSelect: () => pick(p) }));
  // "Your agent" picked over a task (or plan) with its own: yours, by name (none would mean its own again).
  const items = (pick: (agent: AgentRef | undefined) => void): ActionItem[] => startWith(own, (a) => pick(a ?? (own ? mine : undefined)));
  const modes = (pick: (mode: StartMode) => void): ActionItem[] => startModes(canPlanTasks(issue, plansOn), pick);
  return { who: own ? agentName(own) : 'your agent', start, items, modes, place, placeItems };
}

/** Advanced Planning makes a plan: plans are on, and the task isn't one of a plan's already. */
export function canPlanTasks(issue: Issue, plansOn: boolean): boolean {
  return plansOn && !issue.plan;
}

/** Start in Plan First, or in Advanced Planning (`tasks`: where a plan can be made). */
export function startModes(tasks: boolean, pick: (mode: StartMode) => void): ActionItem[] {
  const modes: readonly StartMode[] = tasks ? ['plan', 'tasks'] : ['plan'];
  return modes.map((m) => ({ label: `Start in ${MODE_INFO[m].label}`, hint: MODE_INFO[m].hint, icon: MODE_ICON[m], onSelect: () => pick(m) }));
}

const MODE_ICON: Readonly<Record<StartMode, IconName>> = { plan: 'bulb', tasks: 'gantt' };
