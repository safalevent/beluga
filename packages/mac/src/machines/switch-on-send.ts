import { useSyncExternalStore } from 'react';
import { type ContinueOnInput, continueOn } from '@beluga/machines/move.js';
import { MoveAsk } from '@beluga/machines/move-plan.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import { useBeluga, useMachine } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { type HeldTarget, type MoveTarget, landing, useMoveTargets } from './move-targets.js';
import { carryImages } from './carry-images.js';
import { noteStarted } from './started.js';
import type { FactoryView } from '@beluga/shared/factory.js';
import { useFactories } from '../factory/join/factories.js';
import { useFactoryHere } from '../factory/item/use-factory-item.js';
import { runsWithFor } from '../factory/item/runs-with-pick.js';
import { type CarriedAgent, type MovedPick, runtimeOfRunsWith } from './moved-agent.js';
import { factoryOf } from './move-targets-model.js';
import { carriedAgent, fitOn, pickOnFactory, settleAgent } from './settle-agent.js';

/**
 * Runs on, in a worktree that has started (BLG-1413) or a chat (BLG-1721): picking another computer (or This Mac) moves
 * nothing yet. The chip shows the pick and can be undone; your next message runs Continue On to it
 * (src/machines/move.ts: its branch, changes not committed, scratch folder and conversation) and
 * then goes to its agent there, so the conversation goes on where you picked. While its agent is
 * at work, the move waits for its turn to end. A computer of yours that's asleep is offered too
 * (BLG-1431): Send wakes it first (machines.reach), as starting new work there does; if it doesn't
 * answer, nothing moves and the message stays in the box with the no-answer words.
 *
 * Its agent goes along, never swapped for another by itself (moved-agent.ts): when the place picked
 * doesn't have it, the message waits and a dialog asks you to pick one there.
 */

/** Where the pick goes: a computer's id, or `here` for This Mac. */
export type SwitchTo = string;
export const SWITCH_HERE = 'here';

export interface WorktreeSwitch {
  readonly to: SwitchTo;
  /** picked: waits for Send; waiting: its agent's turn first; moving: on its way; failed: it stayed. */
  readonly phase: 'picked' | 'waiting' | 'moving' | 'failed';
  /** Going to a factory: what it runs with there (it is private until you say). */
  readonly arrive?: ContinueOnInput['arrive'];
  /** The agent you picked for it there (none: the one it runs on now). */
  readonly agent?: MovedPick;
  /** The step it's on ("Sending beluga/x…"), or why it failed. */
  readonly words?: string;
}

/** Beside Runs on, where there is little room: the agent picker next to it says which agent isn't there. */
const PICK_FIRST = 'pick an agent first';

let switches: Readonly<Record<string, WorktreeSwitch>> = {};
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** A worktree's pick is per pane (This Mac's, or a computer's page). */
const keyOf = (machine: string | undefined, wsId: string): string => `${machine ?? SWITCH_HERE}:${wsId}`;

function put(key: string, next: WorktreeSwitch | undefined): void {
  const { [key]: _gone, ...rest } = switches;
  switches = next ? { ...rest, [key]: next } : rest;
  for (const l of [...listeners]) l();
}

/**
 * A worktree or a chat, anywhere. A thread's chat goes with the chat that started it. A Plastic task with no
 * branch of its own (pending changes, Straight to P) goes too: its pending files travel as a shelve.
 */
export const canMove = (ws: Workspace): boolean => !ws.archived && (ws.kind === 'worktree' ? Boolean(ws.branch || (ws.plasticTask && ws.base)) : ws.kind === 'chat' && !ws.thread);

export const toOf = (t: MoveTarget): SwitchTo => t.machine?.id ?? SWITCH_HERE;

export interface SwitchControl {
  readonly pending: WorktreeSwitch | undefined;
  /** Where it can go: awake first, then asleep (woken on Send). */
  readonly targets: readonly MoveTarget[];
  /** Your computers it can't go to now (another version), each with why. */
  readonly held: readonly HeldTarget[];
  /** Where it is now. */
  readonly fromName: string;
  /** The computer it's picked for (none: not picked, or gone from the list). */
  readonly target: MoveTarget | undefined;
  readonly pick: (to: SwitchTo, arrive?: ContinueOnInput['arrive']) => void;
  /** What it runs on now. */
  readonly carried: CarriedAgent;
  /** The agent it goes on with there. */
  readonly pickAgent: (agent: MovedPick) => void;
  /** Going to a factory whose Runs With is another agent than its own, and you picked neither: what to say. */
  readonly askOnFactory: (factory: FactoryView) => string | undefined;
  readonly undo: () => void;
  /** Send with a pick waiting: the move, then `text` to its agent there. False: no pick, send as usual. */
  readonly send: (text: string, putBack: (text: string) => void) => boolean;
}

/** The pick for a started worktree, or a chat, on this pane, and the move it makes on Send. */
export function useWorktreeSwitch(ws: Workspace | undefined): SwitchControl | undefined {
  const { home, client } = useBeluga();
  const factories = useFactories();
  const factoryHere = useFactoryHere();
  const machine = useMachine();
  const where = useMoveTargets();
  const key = ws ? keyOf(machine, ws.id) : '';
  const pending = useSyncExternalStore(subscribe, () => (key ? switches[key] : undefined));
  if (!ws || where.none || !canMove(ws)) return undefined;
  const targets = [...where.targets, ...where.asleep];
  const target = pending ? targets.find((t) => toOf(t) === pending.to) : undefined;

  const carried = carriedAgent(ws, client.store.getState(), factoryHere);
  const askOnFactory = (factory: FactoryView, agent = pending?.agent, arrive = pending?.arrive): string | undefined => {
    if (agent || arrive?.runsWith) return undefined;
    const runsWith = runsWithFor(factory);
    const runs = runsWith && runtimeOfRunsWith(runsWith, factory.runners);
    const same = runs?.runtime === carried.runtime && (!runs.model || runs.model === carried.model);
    return same ? undefined : `Pick what it goes on with on ${factory.name}`;
  };

  const run = async (picked: MoveTarget, { arrive: asked, agent }: Pick<WorktreeSwitch, 'arrive' | 'agent'>, text: string, putBack: (text: string) => void, commit = false): Promise<void> => {
    // On a factory the agent picker picks the account too: what it shows is what it runs with there.
    const factory = factoryOf(picked, factories);
    const runsWith = factory && runsWithFor(factory);
    const arrive = runsWith ? { ...asked, runsWith } : asked;
    const kept = { ...(asked ? { arrive: asked } : {}), ...(agent ? { agent } : {}) };
    const at = (phase: WorktreeSwitch['phase'], words?: string): void => put(key, { to: toOf(picked), phase, ...kept, ...(words ? { words } : {}) });
    at('moving', picked.asleep ? `Waking ${picked.place.name}…` : undefined);
    let t = picked;
    let to: Awaited<ReturnType<typeof where.clientFor>>;
    let made: string;
    let goesOn: MovedPick | undefined;
    let land: ReturnType<typeof landing> | undefined;
    try {
      t = await where.reach(picked, ws.agent?.runtime ?? 'claude');
      if (picked.asleep) at('moving');
      to = await where.clientFor(t);
      // Before anything moves: its agent is there, or you picked one.
      if (factory) {
        if (askOnFactory(factory, agent, asked)) throw new Error(PICK_FIRST);
        goesOn = pickOnFactory(runsWith, agent, factory, home);
      } else {
        const fit = agent ? { pick: agent } : fitOn(carried, to);
        if ('missing' in fit) {
          putBack(text);
          put(key, { to: toOf(picked), phase: 'picked', ...kept });
          openSheet({ kind: 'pick_agent', missing: fit.missing, place: t.place.name, client: to, run: (pick) => void run(picked, { ...kept, agent: pick }, text, putBack, commit) });
          return;
        }
        goesOn = fit.pick;
      }
      land = landing(home, { client: to, ...(t.machine ? { machine: t.machine.id } : {}) }, { id: ws.id, ...(machine ? { machine } : {}) });
      made = await continueOn({
        from: where.fromClient,
        to,
        workspaceId: ws.id,
        fromPlace: where.from,
        toPlace: t.place,
        projectThere: (project) => where.projectOn(t, to, project, (words) => at('moving', words)),
        hereAs: await where.hereAs(),
        wait: true,
        ...(commit ? { commit: true } : {}),
        ...(arrive ? { arrive } : {}),
        onStep: (words) => at('moving', words),
        onLanded: land.onLanded,
        // Said after its step: the chip says it waits for the turn.
        onWaiting: () => at('waiting'),
      });
    } catch (err) {
      land?.back();
      putBack(text);
      // A Plastic task's changes not checked in: asked first, as the ••• menu does.
      if (err instanceof MoveAsk && err.kind === 'checkin') {
        put(key, { to: toOf(picked), phase: 'picked', ...kept });
        openSheet({ kind: 'confirm', title: `Check in and continue on ${picked.place.name}?`, message: err.message, confirm: 'Check In and Continue', run: () => void run(picked, kept, text, putBack, true) });
        return;
      }
      // The chip already says "Stays on …": its words are only why.
      at('failed', err instanceof Error ? err.message : String(err));
      return;
    }
    if (t.machine) noteStarted(t.machine.id, `ws:${made}`);
    put(key, undefined);
    try {
      if (goesOn) await settleAgent(to, made, goesOn, factory ? home : to);
    } catch (err) {
      // It moved, but its agent wasn't set: the message waits in the box there, never sent to another one.
      putBack(text);
      openSheet({ kind: 'step_failed', wsId: made, step: 'continue_on', label: `Set its agent on ${t.place.name}`, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    // Its agent there gets the conversation with this message (carryFrom). It moved either way:
    // a message that didn't go waits in the box there.
    // Pictures pasted where it was go with it (carry-images.ts).
    await carryImages(where.fromClient, to, text)
      .then((carried) => to.call('session.submit', carried, { channel: `ws:${made}` }))
      .catch(() => putBack(text));
  };

  return {
    pending,
    targets,
    held: where.held,
    fromName: where.from.name,
    target,
    // Picking where it is now (or a computer no longer there) takes the pick back.
    pick: (to, arrive) => put(key, targets.some((t) => toOf(t) === to) ? { to, phase: 'picked', ...(arrive ? { arrive } : {}) } : undefined),
    carried,
    pickAgent: (agent) => {
      if (pending?.phase === 'picked' || pending?.phase === 'failed') put(key, { to: pending.to, phase: 'picked', ...(pending.arrive ? { arrive: pending.arrive } : {}), agent });
    },
    askOnFactory: (factory) => askOnFactory(factory),
    undo: () => put(key, undefined),
    send: (text, putBack) => {
      if (!pending) return false;
      // The computer picked left the list before Send (BLG-1426: removed, or now on another version): the message stays in the box, never sent here unasked.
      if (!target) {
        if (pending.phase !== 'picked') return false;
        putBack(text);
        put(key, { to: pending.to, phase: 'failed', words: 'the computer you picked can’t take it now: pick another, or Dismiss to send it here' });
        return true;
      }
      // On its way: this message waits in the box, for the worktree where it lands.
      if (pending.phase === 'moving' || pending.phase === 'waiting') putBack(text);
      else void run(target, pending, text, putBack);
      return true;
    },
  };
}
