import { continueOn } from '@beluga/machines/move.js';
import { MoveAsk } from '@beluga/machines/move-plan.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { useBeluga } from '../lib/beluga.js';
import { useActions } from '../lib/actions.js';
import { attemptStep } from '../lib/step-attempt.js';
import { openSheet } from '../lib/sheets.js';
import { type MoveTarget, useMoveTargets } from './move-targets.js';
import { onMachine } from './pane-model.js';
import { noteStarted } from './started.js';
import { placeMark } from './MachineMark.js';

/**
 * Continue On ▸ in a worktree's ••• (BLG-808): your other computers (This Mac from a computer's
 * page). Its branch, its changes not committed (as they are, BLG-1413), its scratch folder and its
 * conversation go there, its .env is asked about as for any new worktree, and the old one is
 * archived once the new one is there; while its agent works, it waits for the turn. The composer's
 * Runs on chip does the same with your next message (switch-on-send.ts).
 */
export function useContinueOn(ws: Workspace | undefined): ActionItem | undefined {
  const { home } = useBeluga();
  const actions = useActions();
  const where = useMoveTargets();
  // A pending changes or Straight to P task has no branch of its own: its pending files go along as a shelve (docs/plastic.md › Sharing).
  if (!ws || where.none || ws.kind !== 'worktree' || !(ws.branch || (ws.plasticTask && ws.base)) || ws.archived) return undefined;

  // The worktree shows busy while it moves; a failure opens the step-failed alert (the Mac draws no toasts), the new page is the success.
  const go = (target: MoveTarget, opts: { readonly wait?: boolean; readonly commit?: boolean }): Promise<void> =>
    attemptStep(home, ws.id, { id: 'continue_on', label: `Continue on ${target.place.name}` }, async () => {
      try {
        const to = await where.clientFor(target);
        const made = await continueOn({
          from: where.fromClient,
          to,
          workspaceId: ws.id,
          fromPlace: where.from,
          toPlace: target.place,
          projectThere: (project) => where.projectOn(target, to, project, () => undefined),
          hereAs: await where.hereAs(),
          ...opts,
        });
        if (target.machine) noteStarted(target.machine.id, `ws:${made}`);
        const page = { kind: 'workspace' as const, id: made, tab: 'chat' as const };
        actions.run({ type: 'view', view: target.machine ? onMachine(target.machine.id, page) : page });
      } catch (err) {
        if (!(err instanceof MoveAsk)) throw new Error(`${err instanceof Error ? err.message : String(err)}. It stays here as it was.`);
        if (err.kind === 'checkin') openSheet({ kind: 'confirm', title: `Check in and continue on ${target.place.name}?`, message: err.message, confirm: 'Check In and Continue', run: () => void go(target, { ...opts, commit: true }) });
        else openSheet({ kind: 'confirm', title: `Continue on ${target.place.name} once its turn ends?`, message: `Its agent is at work. It continues there as soon as this turn ends.`, confirm: 'Continue Then', run: () => void go(target, { ...opts, wait: true }) });
      }
      return undefined;
    });

  return {
    label: 'Continue On',
    hint: 'Its branch, changes and conversation go along',
    separate: true,
    disabled: !where.targets.length,
    submenu: where.targets.map((t) => ({ label: t.place.name, mark: placeMark(t.machine), onSelect: () => void go(t, {}) })),
    onSelect: () => undefined,
  };
}
