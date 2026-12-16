import { useSyncExternalStore } from 'react';
import type { View } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { MachineView } from '@beluga/machines/machines.js';
import type { PlasticReady, ReadyRun } from '@beluga/machines/ready-model.js';
import { readyLine } from '@beluga/machines/ready-model.js';
import { type Route, projectThere, routeWork } from '@beluga/machines/route.js';
import { toast, type UiStore, useBeluga } from '../lib/beluga.js';
import { useActions } from '../lib/actions.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { runsOnFor } from '../chat/RunsOn.js';
import { runtimeIn } from '../chat/my-agent.js';
import { ensureMachine, machineClientOf } from './pane-clients.js';
import { onMachine, paneOf, sameView } from './pane-model.js';
import { currentMachines, refreshMachines } from './use-machines.js';
import { type ChatStart, chatStartArgs, holdReason, reachFirst, whyNot } from './runs-on-model.js';
import { noteStarted } from './started.js';

/**
 * Start the work on that computer (BLG-788): Runs on picked one of your computers, so the new
 * worktree, chat, plan or sentinel is made there, in the same project: found by its git origin (or
 * name), or made ready there first (folder, clone, tools, setup, each step shown), then made with
 * that computer's client and opened at once in the pane, tagged with its computer.
 */

export type WorkToStart =
  | { readonly kind: 'worktree'; readonly text: string; readonly opts: Record<string, unknown> }
  /** `pick`: what its page picked (agent, model, effort, Plan mode), so it starts there as it would here. */
  | { readonly kind: 'chat'; readonly text: string; readonly pick?: ChatStart }
  | { readonly kind: 'plan'; readonly input: { readonly goal: string } & Record<string, unknown> }
  /** `ask`: words its Claude fills it in from (Describe It); `then`: a recipe's second one, run after it. */
  | { readonly kind: 'sentinel'; readonly draft: Record<string, unknown>; readonly ask?: string; readonly then?: { readonly draft: Record<string, unknown>; readonly on: string } };

export interface Starting {
  readonly machine: MachineView;
  /** What's being started, in words ("a worktree in bob-api"). */
  readonly what: string;
  readonly phase: 'connecting' | 'ready' | 'starting' | 'failed';
  /** Getting the project ready there (its steps). */
  readonly run?: ReadyRun;
  /** The computer's client, once it's there (GettingReady follows the run with it). */
  readonly client?: SocketClient;
  readonly error?: string;
  /** The window still shows it (going elsewhere leaves it to finish on its own). */
  readonly shown: boolean;
  /** Where the window was when it started. */
  readonly from: View;
  /** Start it again, the same way (the failed page's Try Again). */
  readonly retry?: () => void;
  /** What you sent to start it: shown at once as yours, before it's there (BLG-1419). */
  readonly first?: string;
  /** What you added while it gets there: sent to it, in order, as soon as it's made. */
  readonly queued: readonly string[];
}

let current: Starting | undefined;
const listeners = new Set<() => void>();
const set = (next: Starting | undefined): void => {
  current = next;
  for (const l of [...listeners]) l();
};
const patch = (p: Partial<Starting>): void => {
  if (current) set({ ...current, ...p });
};
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** What's starting on a computer now, while the window shows it (Main draws its page instead). */
export function useStarting(view: View): Starting | undefined {
  const s = useSyncExternalStore(subscribe, () => current);
  // Going elsewhere: it goes on by itself, and says when it's done.
  if (s && s.shown && !sameView(s.from, view)) {
    queueMicrotask(() => current === s && patch({ shown: false }));
    return undefined;
  }
  return s?.shown ? s : undefined;
}

/** Add a message while it gets there: it waits here and goes to the new chat as soon as it's made. */
export const queueOnStarting = (text: string): void => {
  if (current && text.trim()) patch({ queued: [...current.queued, text] });
};

/** Take a waiting message back out (it isn't sent anywhere yet). */
export const dropQueuedOnStarting = (at: number): void => {
  if (current) patch({ queued: current.queued.filter((_, i) => i !== at) });
};

/** Leave the page (it isn't started: nothing to undo; a run there goes on). */
export const dismissStarting = (): void => set(undefined);

export interface StartDeps {
  readonly home: SocketClient;
  readonly windowUi: UiStore;
  /** Show a page the way the window does. */
  readonly go: (view: View) => void;
  /** Made from a computer's own page: it's that computer's work already (its client makes it). */
  readonly machine?: string;
}

/**
 * Where work in `project` (this Mac's id) goes now: Runs on's last pick there, else Run New Work
 * On. On a computer's own page (`inMachine`) the work is that computer's already: here.
 */
export function routeFor(home: SocketClient, project: { readonly id?: string; readonly name: string; readonly origin?: string } | undefined, runtime: string): Route {
  const machines = currentMachines();
  if (!machines.length) return { where: 'here' };
  const runsOn = runsOnFor(project?.id, home.store.getState().prefs.runOn, machines);
  return routeWork({ runsOn, machines, hereName: upFirst(thisComputer()), runtime, ...(project ? { project: { name: project.name, ...(project.origin ? { origin: project.origin } : {}) } } : {}) });
}

const CONNECT_MS = 20_000;
const POLL_MS = 700;
/** How long getting a project ready rides over a link that drops (a computer's Wi-Fi blinking) before it says so. */
const READY_LOST_MS = 60_000;
/** Reaching a computer that looked asleep: this many tries (each up to the daemon's own wait), this far apart. */
const REACH_TRIES = 3;
const REACH_GAP_MS = 3_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Words for a computer that still doesn't answer: what it may be, and what to do. */
const noAnswer = (name: string): string => `${name} didn’t answer. It may be asleep, turned off or offline: wake it (or check its network), then Try Again.`;

/**
 * The computer's client, dialled again while it fails (a pane link that couldn't open tries anew:
 * ensureMachine does nothing while one is open or opening).
 */
export async function clientOf(machine: MachineView, d: Pick<StartDeps, 'home' | 'windowUi'>): Promise<SocketClient> {
  const until = Date.now() + CONNECT_MS;
  for (;;) {
    ensureMachine(machine.id, d.home, d.windowUi);
    const c = machineClientOf(machine.id);
    if (c) return c;
    if (Date.now() > until) throw new Error(noAnswer(machine.name));
    await sleep(150);
  }
}

/**
 * A computer that looked asleep or offline, reached now (BLG-1325): your Mac asks it again a few
 * times, and once it answers, checks it can run `runtime` (what it said before it slept may be old).
 * → it as it is now.
 */
async function reachNow(home: SocketClient, machine: MachineView, runtime: string): Promise<MachineView> {
  for (let i = 0; i < REACH_TRIES; i++) {
    const now = (await home.call('machines.reach', machine.id).catch(() => null)) as MachineView | null;
    if (now?.status === 'online') {
      refreshMachines(home);
      const why = whyNot(now, runtime);
      if (why) throw new Error(`${now.name} answered, but can’t take it: ${why}.`);
      return now;
    }
    if (i < REACH_TRIES - 1) await sleep(REACH_GAP_MS);
  }
  throw new Error(noAnswer(machine.name));
}

/** The project's id on that computer: there already, or made ready there (each step shown). */
async function projectOn(client: SocketClient, machine: MachineView, project: { readonly id: string; readonly name: string }, d: StartDeps): Promise<string> {
  const origin = ((await d.home.call('projects.origin', project.id).catch(() => null)) as string | null) ?? undefined;
  const plastic = origin?.startsWith('plastic:') ? await plasticReady(d.home, project.id) : undefined;
  return projectReadyOn(client, machine, { name: project.name, ...(origin ? { origin } : {}), ...(plastic ? { plastic } : {}) }, (run) => patch({ phase: 'ready', run, client }));
}

/** A Plastic project's branch here, and whether its tasks leave the art out: the other computer's workspace is made the same. */
export async function plasticReady(home: SocketClient, projectId: string): Promise<PlasticReady | undefined> {
  const p = home.store.getState().projects.find((x) => x.id === projectId);
  if (!p?.base) return undefined;
  const choice = (await home.call('projects.copyChoice', projectId).catch(() => null)) as { use?: string } | null;
  return { branch: p.base, ...(choice?.use === 'lean' ? { codeOnly: true } : {}) };
}

/**
 * A project (by its git origin, else its name) on a computer: there already, or got ready there
 * from its origin, each step of that run told to `onRun` → its id there. Move To uses it too (BLG-806).
 */
export async function projectReadyOn(client: SocketClient, machine: MachineView, project: { readonly name: string; readonly origin?: string; readonly plastic?: PlasticReady }, onRun?: (run: ReadyRun) => void): Promise<string> {
  const { origin } = project;
  // There already: the project with the same origin (as the computer reports its projects), else the same name.
  const named = projectThere(machine, project) ?? project.name;
  const known = client.store.getState().projects.find((p) => p.name === named && p.root);
  if (known) return known.id;
  // Not there: the computer gets it ready from its origin.
  if (!origin) throw new Error(`${project.name} has no git origin here to get it from, so ${machine.name} can’t get it`);
  let run = (await client.call('machines.ready.start', origin, project.name, ...(project.plastic ? [project.plastic] : []))) as ReadyRun;
  onRun?.(run);
  let heard = Date.now();
  while (run.state !== 'done') {
    if (run.state === 'failed') throw new Error(readyLine(run));
    await sleep(POLL_MS);
    // A link that drops a moment (undefined) is asked again; a run the computer doesn't know any more (null) is over.
    const next = (await client.call('machines.ready.status', run.id).catch(() => undefined)) as ReadyRun | null | undefined;
    if (next === null) throw new Error(`${machine.name} stopped getting ${project.name} ready`);
    if (next === undefined) {
      if (Date.now() - heard > READY_LOST_MS) throw new Error(`${machine.name} stopped answering while getting ${project.name} ready. ${noAnswer(machine.name)}`);
      continue;
    }
    heard = Date.now();
    run = next;
    onRun?.(run);
  }
  if (!run.projectId) throw new Error(`${machine.name} got ${project.name} ready, but it isn’t listed there`);
  return run.projectId;
}

/** Make it with the computer's client → its page there. */
async function make(client: SocketClient, projectId: string | undefined, what: WorkToStart): Promise<View> {
  switch (what.kind) {
    case 'worktree': {
      const id = (await client.call('workspaces.startWorktree', projectId!, what.text, what.opts as never)) as string | undefined;
      if (!id) throw new Error('The worktree wasn’t made there');
      return { kind: 'workspace', id, tab: 'chat' };
    }
    case 'chat': {
      // In the project there, or (none) in the computer's own chats, outside any project.
      const space = projectId ?? 'chats';
      const before = new Set(client.store.getState().projects.flatMap((p) => p.workspaces.map((w) => w.id)));
      const [, , , opts] = chatStartArgs(space, what.text, what.pick);
      await (opts ? client.call('workspaces.startChat', space, what.text, null, opts) : client.call('workspaces.startChat', space, what.text));
      // The computer shows its new chat on the screen that asked; else the chat that wasn't there before.
      const shown = client.store.getState().view;
      if (shown.kind === 'workspace' && !before.has(shown.id)) return shown;
      const made = client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat' && !before.has(w.id));
      if (made) return { kind: 'workspace', id: made.id, tab: 'chat' };
      return projectId ? { kind: 'project', id: projectId } : { kind: 'assistant' };
    }
    case 'plan': {
      // None: no project there either (or it makes a new one, when that's what was picked).
      const plan = (await client.call('plans.create', { ...what.input, ...(projectId ? { projectId } : {}) } as never)) as { id: string };
      return { kind: 'plan', id: plan.id };
    }
    case 'sentinel': {
      const made = (await client.call('sentinel.create', { ...what.draft, projectId: projectId ?? null } as never)) as { id: string } | undefined;
      if (!made?.id) throw new Error('The sentinel wasn’t made there');
      if (what.then) await client.call('sentinel.create', { ...what.then.draft, projectId: projectId ?? null, trigger: { kind: 'after', sentinelId: made.id, on: what.then.on } } as never);
      if (what.ask) void client.call('sentinel.ask', made.id, what.ask).catch(() => undefined);
      return { kind: 'sentinel_page', id: made.id };
    }
  }
}

/** How a start goes: the work's runtime, and whether to reach the computer first (it looked asleep). */
export interface StartHow {
  readonly runtime: string;
  readonly reach?: boolean;
  /** Messages already waiting for it (a Try Again keeps them). */
  readonly queued?: readonly string[];
}

/** Messages you added while it got there, sent to its chat in order (one that fails says so). */
async function sendQueued(client: SocketClient, home: SocketClient, page: View, queued: readonly string[]): Promise<void> {
  if (page.kind !== 'workspace') return;
  for (const text of queued) {
    try {
      await client.call('session.submit', text, { channel: `ws:${page.id}` });
    } catch (err) {
      toast(home, `Couldn’t send a waiting message: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
  }
}

/**
 * Start `what` on `machine`, in this Mac's `project` (none: work outside a project). Shows its page
 * while it gets there; opens what it made there at once (or, if you went elsewhere, says so). A
 * failure keeps the page with Try Again, which reaches the computer first.
 */
export async function startThere(d: StartDeps, machine: MachineView, project: { readonly id: string; readonly name: string } | undefined, what: WorkToStart, how?: StartHow): Promise<boolean> {
  const words = what.kind === 'worktree' ? 'a worktree' : what.kind === 'chat' ? 'a chat' : what.kind === 'plan' ? 'a plan' : 'a sentinel';
  // Try Again keeps what you added meanwhile (read when it's clicked).
  const retry = how ? () => void startThere(d, machine, project, what, { ...how, reach: true, queued: current?.queued ?? [] }) : undefined;
  const first = what.kind === 'worktree' || what.kind === 'chat' ? what.text : undefined;
  set({ machine, what: project ? `${words} in ${project.name}` : words, phase: 'connecting', shown: true, from: d.home.store.getState().view, queued: how?.queued ?? [], ...(first ? { first } : {}), ...(retry ? { retry } : {}) });
  try {
    if (how?.reach) machine = await reachNow(d.home, machine, how.runtime);
    const client = await clientOf(machine, d);
    patch({ client });
    const projectId = project ? await projectOn(client, machine, project, d) : undefined;
    patch({ phase: 'starting' });
    const page = await make(client, projectId, what);
    if (page.kind === 'workspace') noteStarted(machine.id, `ws:${page.id}`);
    const shown = current?.shown ?? false;
    const queued = current?.queued ?? [];
    set(undefined);
    void sendQueued(client, d.home, page, queued);
    if (shown || paneOf(d.home.store.getState().view).machine === machine.id) d.go(onMachine(machine.id, page));
    else toast(d.home, `${upFirst(words)} started on ${machine.name}`, 'success');
    return true;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (current?.shown) patch({ phase: 'failed', error });
    else {
      set(undefined);
      toast(d.home, `Couldn’t start ${words} on ${machine.name}: ${error}`, 'error');
    }
    return false;
  }
}

/** What a view that makes work needs to send it to a computer. */
export function useStartDeps(): StartDeps {
  const { home, ui, machine } = useBeluga();
  const actions = useActions();
  return { home, windowUi: ui.windowStore, go: (view) => actions.run({ type: 'view', view }), ...(machine ? { machine } : {}) };
}

/** Sent to a computer; held (the chip names a computer that can't take it now: nothing starts, the words stay); or here. */
export type Sent = 'sent' | 'held' | 'here';

/**
 * Where Runs on sends work in this Mac's `projectId` ('chats' or none: outside a project, `folder`:
 * a folder chat's folder on this Mac): started there ('sent'); held when the chip names a computer
 * that can't take it, said in words and nothing started ('held'); or made here by the caller ('here').
 * `ownRuntime`: the runtime the work itself picked; none: the project's agent, else yours (BLG-1325).
 */
export function sendToComputer(d: StartDeps, projectId: string | undefined, ownRuntime: string | undefined, what: WorkToStart, folder?: string): Sent {
  if (d.machine) return 'here';
  const project = projectId && projectId !== 'chats' ? d.home.store.getState().projects.find((p) => p.id === projectId) : undefined;
  const runtime = ownRuntime ?? runtimeIn(d.home.store.getState().prefs, project?.name);
  const machines = currentMachines();
  const route = routeFor(d.home, project ? { id: project.id, name: project.name } : undefined, runtime);
  const picked = runsOnFor(project?.id, d.home.store.getState().prefs.runOn, machines);
  const where = project ? { id: project.id, name: project.name } : undefined;
  // It looked asleep or offline (BLG-1325): reach it first, on the starting page, instead of refusing.
  const sleeping = reachFirst(route, picked, machines, folder);
  if (sleeping) {
    void startThere(d, sleeping, where, what, { runtime, reach: true });
    return 'sent';
  }
  const why = holdReason(route, picked, machines, runtime, upFirst(thisComputer()), folder);
  if (why) {
    toast(d.home, why, 'warn');
    return 'held';
  }
  if (route.where === 'here') {
    if (route.why) toast(d.home, route.why, 'info');
    return 'here';
  }
  void startThere(d, route.machine, where, what, { runtime });
  return 'sent';
}
