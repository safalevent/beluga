import { type ContinueOnInput, continueOn } from '@beluga/machines/move.js';
import { MoveAsk } from '@beluga/machines/move-plan.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { errorWords } from '@beluga/shared/step-failure.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { type MoveTarget, landing, useMoveTargets } from './move-targets.js';
import { continueOnInput, continueRows, factoryOf } from './move-targets-model.js';
import { noteStarted } from './started.js';
import { canMove } from './switch-on-send.js';
import { placeMark } from './MachineMark.js';
import { upFirst } from '../lib/os-words.js';
import { useOwnerWhy } from '../factory/item/use-factory-item.js';
import { useFactories } from '../factory/join/factories.js';
import { keepPick, readPick } from '../factory/item/runs-with-pick.js';
import { useFactoryHere } from '../factory/item/use-factory-item.js';
import { missingWords } from './moved-agent.js';
import { carriedAgent, fitOn, pickOnFactory, settleAgent } from './settle-agent.js';

/**
 * Continue On ▸ in a worktree's ••• (BLG-808): your other computers (This Mac from a computer's
 * page). Its branch, its changes not committed (as they are, BLG-1413), its scratch folder and its
 * conversation go there, its .env is asked about as for any new worktree, and the old one is
 * archived once the new one is there; while its agent works, it waits for the turn. A chat with no
 * worktree goes the same way (BLG-1694). The composer's place chip has the same menu for a chat
 * (chat/PlaceChip.tsx), with `onPick`: a pick there moves nothing until your next message, as a
 * worktree's does (switch-on-send.ts).
 */
export function useContinueOn(ws: Workspace | undefined, { onPick }: { readonly onPick?: (target: MoveTarget, arrive?: ContinueOnInput['arrive']) => void } = {}): ActionItem | undefined {
  const { home, client } = useBeluga();
  const factoryHere = useFactoryHere();
  const where = useMoveTargets();
  // On a factory: only its owner, whom they let in, or an admin moves it away (BLG-1572), shown disabled with why.
  const moveRule = useOwnerWhy('move');
  const factories = useFactories();
  if (!ws || where.none || !canMove(ws)) return undefined;
  const name = ws.name;
  const goes = ws.kind === 'worktree' ? 'its branch, changes and conversation' : 'its conversation and files';

  const go = async (target: MoveTarget, opts: { readonly wait?: boolean; readonly commit?: boolean; readonly arrive?: ContinueOnInput['arrive'] }): Promise<void> => {
    toast(home, opts.wait ? `${name} continues on ${target.place.name} once its agent’s turn ends` : `Continuing ${name} on ${target.place.name}…`, 'info');
    let land: ReturnType<typeof landing> | undefined;
    try {
      const to = await where.clientFor(target);
      // Its agent goes along, never swapped for another by itself (moved-agent.ts).
      const factory = factoryOf(target, factories);
      const fit = factory ? { pick: pickOnFactory(opts.arrive?.runsWith, undefined, factory, home) } : fitOn(carriedAgent(ws, client.store.getState(), factoryHere), to);
      if ('missing' in fit) throw new Error(`${missingWords(fit.missing, target.place.name)}. Choose ${target.place.name} under the message box, then the agent beside it`);
      land = landing(home, { client: to, ...(target.machine ? { machine: target.machine.id } : {}) }, { id: ws.id, ...(where.from.id ? { machine: where.from.id } : {}) });
      const made = await continueOn({
        ...continueOnInput(where, target, to, ws.id, (project) => where.projectOn(target, to, project, () => undefined), opts),
        hereAs: await where.hereAs(),
        ...(opts.commit ? { commit: true } : {}),
        onLanded: land.onLanded,
      });
      if (fit.pick) await settleAgent(to, made, fit.pick, factory ? home : to);
      if (target.machine) noteStarted(target.machine.id, `ws:${made}`);
      toast(home, `${name} continues on ${target.place.name}, with ${goes}`, 'success');
    } catch (err) {
      if (err instanceof MoveAsk) {
        if (err.kind === 'checkin') openSheet({ kind: 'confirm', title: `Check in and continue on ${target.place.name}?`, message: err.message, confirm: 'Check In and Continue', run: () => void go(target, { ...opts, commit: true }) });
        else openSheet({ kind: 'confirm', title: `Continue on ${target.place.name} once its turn ends?`, message: `Its agent is at work. It continues there as soon as this turn ends.`, confirm: 'Continue Then', run: () => void go(target, { ...opts, wait: true }) });
        return;
      }
      land?.back();
      // The Mac draws no toasts, so a failure opens the step-failed alert. Not attemptStep: this can wait a whole turn, and the worktree isn't busy meanwhile.
      openSheet({ kind: 'step_failed', wsId: ws.id, step: 'continue_on', label: `Continue on ${target.place.name}`, error: `${errorWords(err)}. It stays here as it was.` });
    }
  };

  const choose = (target: MoveTarget, arrive?: ContinueOnInput['arrive']): void => (onPick ? onPick(target, arrive) : void go(target, arrive ? { arrive } : {}));

  return {
    label: 'Continue On',
    hint: moveRule.why ?? (where.targets.length ? `${upFirst(goes)} go along` : 'None of your other places is online now'),
    separate: true,
    disabled: !where.targets.length || Boolean(moveRule.why),
    submenu: continueRows(where.targets, factories, readPick).map((row): ActionItem => {
      const mark = placeMark(row.target.machine);
      if (!row.choices || !row.access) return { label: row.label, mark, onSelect: () => choose(row.target) };
      const access = row.access;
      const factory = factoryOf(row.target, factories);
      // Step 3 (docs/factory.md): what it runs with there; the pick is kept as your default on that factory.
      return {
        label: row.label,
        mark,
        ...(row.hint ? { hint: row.hint } : {}),
        submenu: row.choices.map((c) => ({
          label: c.label,
          ...(c.why ? { hint: c.why, disabled: true } : {}),
          checked: c.picked,
          onSelect: () => {
            if (factory) keepPick(factory.id, c.key);
            choose(row.target, { access, runsWith: c.runsWith });
          },
        })),
        onSelect: () => undefined,
      };
    }),
    onSelect: () => undefined,
  };
}
