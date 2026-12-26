import { useRef, useState } from 'react';
import { type SeveralNext, nextOfSeveral, pickLabel, togetherLabel } from '@beluga/core/branch-several.js';
import type { BranchState, BranchStep } from '@beluga/core/branch-state.js';
import type { AppState } from '@beluga/core/store.js';
import { activityOf, findWorkspace } from '@beluga/ui/workspace-models.js';
import type { MergeMethod } from '@beluga/workspaces/pr.js';
import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Tip, cx } from '../components/ui.js';
import { lastMethod } from '../dialogs/native/PullRequestSheet.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { holdsToRun, useHoldToConfirm } from '../lib/hold-confirm.js';
import { useMorphButton } from '../lib/morph-button.js';
import { showWorktree } from '../lib/panel.js';
import { askSlackFirst } from '../lib/slack-offer.js';
import { sameDeep } from '../lib/stable.js';
import { takeTogether, togetherKey } from '../lib/step-together.js';
import { useBusyAmong } from '../lib/ws-busy.js';
import { shortLabel, useStepWhy } from './BranchControl.js';
import { type StepEnv, branchItems, callStep, runBranchStep, stepIcon, stepLabel } from './branch-menu.js';
import { planToShipOf, shipsBranch, unfinishedPlanOf } from './plan-hold.js';
import { usePlanActions } from '../plans/use-plans.js';
import { toolbarActions } from './toolbar-actions.js';
import s from './BranchControl.module.css';

/** One of a chat's worktrees, as its header knows it. */
export interface WorktreeOfChat {
  readonly id: string;
  readonly projectId: string;
  readonly project: string;
  /** What tells it from the others: its project, and its branch when two are in one project. */
  readonly name: string;
  readonly branch: BranchState | undefined;
}

/** Whether a worktree's next step waits: its agent works, or its plan isn't done or ships it. */
interface Holds {
  readonly working: boolean;
  readonly plan: boolean;
  /** Its plan is done and not in main yet: the plan's page ships it. */
  readonly shipPlan?: string;
}

function holdsOf(state: AppState, id: string): Holds {
  const done = planToShipOf(state.plans, id);
  return { working: activityOf(state.log, `ws:${id}`).running, plan: done !== undefined || unfinishedPlanOf(state.plans, id) !== undefined, ...(done ? { shipPlan: done.id } : {}) };
}

const waitsFor = (step: BranchStep | undefined, holds: Holds | undefined): boolean => Boolean(step && holds && ((holds.working && step.id !== 'open_pr') || (holds.plan && shipsBranch(step.id))));

/** A letter's width in the button, about. */
const LETTER_W = 7.4;
/** When the header is narrow, a button that only opens the menu keeps words this short, while the title can give them this much of its room. Else its number. */
const SHORT_LETTERS = 11;
const TITLE_GIVES = 140;

function wordsOf(next: SeveralNext, worktrees: readonly WorktreeOfChat[], method: MergeMethod, short: boolean, letters?: number): string {
  switch (next.kind) {
    case 'together':
      return togetherLabel(next.step.id, next.ids.length, next.total, short ? shortLabel(next.step) : stepLabel(next.step, method));
    case 'one':
      return `${(short ? shortLabel(next.step) : stepLabel(next.step, method)).replace(/…$/, '')} · ${worktrees.find((w) => w.id === next.id)?.name ?? ''}`;
    case 'pick':
      return pickLabel(next, letters);
    case 'none':
      return short ? String(worktrees.length) : `${worktrees.length} Worktrees`;
  }
}

/**
 * The one button of a chat that works in several worktrees, however many there are. It takes the next
 * step in all of them when they share it, names the worktree when only one has a step, and else opens
 * the menu, named after the step they share if each has to take it on its own (core/branch-several.ts).
 * The menu has a row per worktree: where it stands, its next step, and under it every action that
 * worktree's own branch button would have.
 */
export function SeveralControl({ chatId, worktrees, room }: { chatId: string; worktrees: readonly WorktreeOfChat[]; /** The width its words may take. */ room: number }) {
  const api = useApi();
  const { client } = useBeluga();
  const actions = useActions();
  const pins = useApp((st) => st.prefs.branchPins ?? {});
  const [method, setMethod] = useState<MergeMethod>(lastMethod);
  const holds = useApp((st) => Object.fromEntries(worktrees.map((w) => [w.id, holdsOf(st, w.id)])), sameDeep);
  const busyIds = useBusyAmong([togetherKey(chatId), ...worktrees.map((w) => w.id)]);
  const ownerWhy = useStepWhy();
  const { open: openPlan } = usePlanActions();
  const env: StepEnv = { client, api, actions, method, setMethod };

  const next = nextOfSeveral(worktrees.map((w) => ({ id: w.id, ...(w.branch?.steps[0] ? { step: w.branch.steps[0] } : {}), waits: waitsFor(w.branch?.steps[0], holds[w.id]) })));
  const step = next.kind === 'together' || next.kind === 'one' ? next.step : undefined;
  const one = next.kind === 'one' ? worktrees.find((w) => w.id === next.id) : undefined;
  const busy = busyIds.has(togetherKey(chatId)) || (next.kind === 'together' ? next.ids.some((id) => busyIds.has(id)) : one !== undefined && busyIds.has(one.id));
  const why = ownerWhy(step?.id);

  const run = (): void => {
    if (busy || why) return;
    if (one?.branch && step) return runBranchStep(env, one.id, one.branch, step);
    if (next.kind !== 'together') return;
    // All of them done with: the chat goes with its worktrees, as its own Archive does (one dialog, one Restore).
    if (next.step.id === 'archive') return actions.run({ type: 'ws', id: chatId, action: 'archive' });
    const label = stepLabel(next.step, method);
    const targets = worktrees.filter((w) => next.ids.includes(w.id));
    const branchNow = (id: string): BranchState | undefined => {
      const state = client.store.getState();
      const ws = findWorkspace(state.projects, id);
      return ws && !ws.archived ? toolbarActions(state, ws).branch : undefined;
    };
    const go = (): void => void takeTogether({ client, chatId, step: next.step, label, targets, branchNow, mayRun: (id, x) => !waitsFor(x, holdsOf(client.store.getState(), id)), call: (id) => callStep(api, id, next.step.id, method) });
    if (next.step.id === 'merge_pr' || next.step.id === 'merge_auto' || next.step.id === 'land') askSlackFirst(client, next.ids, label, go);
    else go();
  };
  const held = holdsToRun(step?.id) && !busy && !why;
  const hold = useHoldToConfirm(held, run, `${step?.id ?? ''}:${next.kind === 'together' ? next.ids.join() : (one?.id ?? '')}`);
  const button = useRef<HTMLButtonElement>(null);
  useMorphButton(button, `${next.kind}:${step?.id ?? ''}`, chatId);

  const items = worktrees.map((w): ActionItem => {
    const { branch } = w;
    const main = branch?.steps[0];
    const hold = holds[w.id];
    const waits = waitsFor(main, hold);
    const working = busyIds.has(w.id);
    const own = branch ? branchItems(env, { wsId: w.id, branch, pins, busy: working, locked: waits, holdsShip: hold?.plan ?? false, ownerWhy }) : [];
    const shipPlan = hold?.shipPlan;
    const steps: ActionItem[] = [
      ...(shipPlan ? [{ label: 'Open Plan', hint: 'The plan is done: its page takes its work to main', icon: 'flag' as const, onSelect: () => openPlan(shipPlan) }] : []),
      // A step of it is under way: the others wait, and look it.
      ...(working ? own.map((x) => ({ ...x, disabled: true })) : own),
    ];
    return {
      label: w.name,
      mark: <ProjectIcon id={w.projectId} name={w.project} size={14} />,
      hint: `${branch?.label ?? 'No changes yet'}${branch?.pr ? ` · PR #${branch.pr.number}` : ''}${waits ? (hold?.working ? ' · its agent is still at work' : shipPlan ? ' · its plan is ready to ship' : ' · waits for its plan') : ''}`,
      ...(branch ? { hintTone: branch.tone } : {}),
      note: working ? 'Working…' : shipPlan ? 'Open Plan' : main ? stepLabel(main, method).replace(/…$/, '') : 'Nothing to do',
      onSelect: () => undefined,
      submenu: [
        ...steps,
        { label: 'Show Changes', icon: 'diff', separate: steps.length > 0, onSelect: () => showWorktree(client.store.getState(), w.id, 'changes') },
      ],
    };
  });

  // The full words while they fit, else a word or two.
  const full = wordsOf(next, worktrees, method, false);
  const words = full.length * LETTER_W <= room ? full : wordsOf(next, worktrees, method, true, Math.min(SHORT_LETTERS, Math.floor((room + TITLE_GIVES) / LETTER_W)));
  const nameOf = (id: string): string => worktrees.find((w) => w.id === id)?.name ?? '';

  if (!step) {
    const shared = next.kind === 'pick' ? next.shared : undefined;
    const notYet = shared ? worktrees.filter((w) => w.branch?.steps[0] && !shared.ids.includes(w.id)).map((w) => w.name) : [];
    const tip =
      next.kind === 'none'
        ? 'Nothing to do in this chat’s worktrees yet'
        : shared
          ? `Pick a worktree: ${shared.ids.map(nameOf).join(', ')}${notYet.length ? ` · not ready yet: ${notYet.join(', ')}` : ''}`
          : `Each has its own next step: ${worktrees.flatMap((w) => (w.branch?.steps[0] ? [`${w.name}: ${stepLabel(w.branch.steps[0], method).replace(/…$/, '')}`] : [])).join(' · ')}`;
    return (
      <span className={s.wrap} role="group" aria-label="This chat’s worktrees" data-several={next.kind}>
        <ActionsDropdown items={items} align="end">
          <Button ref={button} size="large" icon={shared ? stepIcon(shared.step) : 'branch'} className={s.pickOne} title={tip} aria-label={`${full}: each worktree and its steps`} data-branch-more={chatId}>
            <span className={s.swap}>{busyIds.has(togetherKey(chatId)) ? 'Working…' : words}</span>
            <Icon name="chevronDown" size={11} className={s.pickArrow} />
          </Button>
        </ActionsDropdown>
      </span>
    );
  }

  const branches = next.kind === 'together' ? worktrees.filter((w) => next.ids.includes(w.id)).map((w) => w.branch) : [one?.branch];
  const variant = step.id === 'merge_pr' || step.id === 'merge' || step.id === 'merge_push' ? 'merge' : 'primary';
  const red = Boolean(step.danger) || branches.every((b) => b?.tone === 'error');
  const tone = cx(red && s.mainError, !red && branches.every((b) => b?.tone === 'merged') && s.mainMerged);
  const where = next.kind === 'together' ? next.ids.map(nameOf).join(', ') : (one?.name ?? '');
  const left = next.kind === 'together' ? worktrees.filter((w) => !next.ids.includes(w.id)).map((w) => w.name) : [];
  const tip = why ?? `${held ? 'Press and hold · ' : ''}${step.id === 'archive' && next.kind === 'together' ? 'Puts the chat away with all its worktrees. Restore brings them back' : `${stepLabel(step, method).replace(/…$/, '')} in ${where}`}${left.length ? ` · not in ${left.join(', ')}` : ''}`;
  return (
    <span className={s.wrap} role="group" aria-label="This chat’s worktrees" data-several={next.kind}>
      <Tip label={tip}>
        <Button ref={button} size="large" variant={variant} icon={stepIcon(step)} className={cx(s.main, s.mainSplit, tone, held && s.hold, hold.holding && s.holding, hold.nudged && s.nudged)} disabled={busy || Boolean(why)} data-owner-why={why} data-branch-step={step.id} data-hold={held ? (hold.holding ? 'filling' : 'ready') : undefined} aria-description={held ? 'Press and hold' : undefined} {...(held ? hold.bind : {})} onClick={held ? undefined : run}>
          <span className={cx(s.swap, s.several)}>{busy ? 'Working…' : hold.nudged ? `Hold to ${shortLabel(step)}` : words}</span>
        </Button>
      </Tip>
      <ActionsDropdown items={items} align="end">
        <Button size="large" variant={variant} className={cx(s.more, tone)} aria-label="Each worktree and its steps" data-branch-more={chatId}>
          <Icon name="chevronDown" size={11} />
        </Button>
      </ActionsDropdown>
    </span>
  );
}
