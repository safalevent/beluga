import { useRef, useState } from 'react';
import type { BranchState, BranchStep, BranchTone } from '@beluga/core/branch-state.js';
import type { MergeMethod } from '@beluga/workspaces/pr.js';
import { lastMethod } from '../dialogs/native/PullRequestSheet.js';
import { Icon, type IconName } from '../components/Icon.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { useMorphButton } from '../lib/morph-button.js';
import { activityOf } from '@beluga/ui/workspace-models.js';
import { holdsToRun, useHoldToConfirm } from '../lib/hold-confirm.js';
import { useWsBusy } from '../lib/ws-busy.js';
import { type StepEnv, branchItems, runBranchStep, stepIcon, stepLabel } from './branch-menu.js';
import { planToShipOf, shipsBranch, unfinishedPlanOf } from './plan-hold.js';
import { usePlanShip } from '../plans/use-plan-ship.js';
import s from './BranchControl.module.css';
import { useOwnerWhy } from '../factory/item/use-factory-item.js';

const PILL_ICON: Record<BranchTone, IconName> = { merged: 'merge', ok: 'check', error: 'alert', warn: 'alert', wait: 'clock', info: 'branch', muted: 'branch' };

export type BranchFold = 'none' | 'pill' | 'all';

/** The steps that put a worktree's branch into another (on a factory: its owner's to take). */
const MERGES: ReadonlySet<string> = new Set(['merge', 'merge_push', 'merge_pr', 'merge_auto', 'merge_admin', 'land', 'push_main']);

/** On a factory (BLG-1572): Merge and Archive only for its owner, whom they let in, or an admin; shown disabled, with why. */
export function useStepWhy(): (id: string | undefined) => string | undefined {
  const mergeRule = useOwnerWhy('merge');
  const archiveRule = useOwnerWhy('archive');
  return (id) => (id === undefined ? undefined : MERGES.has(id) ? mergeRule.why : id === 'archive' || id === 'delete' ? archiveRule.why : undefined);
}

const STEP_SHORT: Partial<Record<BranchStep['id'], string>> = { finish: 'Finish', pr: 'Create PR', open_pr: 'Open PR', pr_draft: 'Draft PR', pr_original: 'Create PR', pr_own: 'Own PR', pr_claude: 'Create PR', pr_custom: 'Create PR', merge_pr: 'Merge', merge: 'Merge', merge_push: 'Merge', land: 'Land', land_on: 'Straight', land_off: 'Stay', merge_auto: 'Auto-merge', merge_admin: 'Merge', cancel_auto: 'Cancel', update_branch: 'Update', mark_ready: 'Ready', review_claude: 'Review', fix_checks: 'Fix Checks', investigate_deploy: 'Fix Deploy', resolve_pr: 'Resolve Conflicts', merge_claude: 'Resolve Conflicts', push: 'Push', push_main: 'Push', plastic_review: 'Review', update_main: 'Update', rerun_checks: 'Re-run' };

/**
 * A step in a word or two, for the folded toolbar: the icon alone didn't say enough ("PR" alone didn't
 * either), and a bare "Resolve" or "Fix" read as the review comments or anything at all (BLG-753).
 */
export const shortLabel = (step: BranchStep): string => STEP_SHORT[step.id] ?? step.label.replace(/…$/, '').split(' ')[0]!;

/**
 * Folded, a quiet pill (no pull request, nothing to fix: "3 changes") is only an icon that reads as
 * a warning, so it goes: its words move to the step's tip. A branch with nothing on it (No changes)
 * has nothing to say, so it never has one.
 */
export const pillHidden = (branch: BranchState, fold: BranchFold): boolean => !branch.pr && (branch.kind === 'clean' || (fold !== 'none' && Boolean(branch.steps[0]) && (branch.tone === 'muted' || branch.tone === 'info')));

interface BranchProps {
  wsId: string;
  branch: BranchState;
  fold?: BranchFold;
  /** The deploy after its merge failed: Fix Deploy leads, the branch's steps move to its menu. */
  deployFailed?: boolean;
  /** The deploy after its merge still runs: Archive and Delete can wait for it (When the Deploy Succeeds). */
  deployLive?: boolean;
  /** What it waits to do once the deploy passes (the worktree's afterDeploy). */
  afterDeploy?: 'archive' | 'delete';
}

/** After a failed deploy: your agent finds out why (see core/ci/deploy.ts's prompt). */
const INVESTIGATE: BranchStep = { id: 'investigate_deploy', label: 'Fix Deploy…', hint: 'The deploy after this merge failed: your agent reads the failed logs, finds the cause and fixes it with a new pull request (or says which setting to change)', claude: true };

/** The branch with Fix Deploy leading, when the deploy failed. */
export const withDeploy = (branch: BranchState, failed: boolean | undefined): BranchState => (failed ? { ...branch, steps: [INVESTIGATE, ...branch.steps], menu: [INVESTIGATE, ...branch.menu] } : branch);

/**
 * Where a worktree's branch stands, as a small pill beside its name on the title line (Merged in
 * purple, Ready to merge in green, Conflicts in red…, its pull request's number too). It sits with
 * the name rather than the buttons, so the right side keeps only what you can do. It opens the pull
 * request when there is one. Folded (`pill` or `all`), it keeps its icon and number, its words in its tip.
 */
export function BranchPill({ wsId, branch, fold = 'none' }: BranchProps) {
  const actions = useActions();
  if (pillHidden(branch, fold)) return null;
  const pill = (
    <span className={cx(s.pill, s[`pill_${branch.tone}`])} data-branch-state={branch.kind}>
      <Icon name={PILL_ICON[branch.tone]} size={10} />
      {fold === 'none' ? branch.label : null}
      {branch.pr ? <span className={s.pillPr}>#{branch.pr.number}</span> : null}
    </span>
  );
  return (
    <Tip label={`${fold === 'none' ? '' : `${branch.label}: `}${branch.detail}${branch.pr ? ' · open the pull request' : ''}`}>
      {branch.pr ? (
        <button type="button" className={s.pillButton} onClick={() => actions.run({ type: 'ws', id: wsId, action: 'pr' })}>
          {pill}
        </button>
      ) : (
        pill
      )}
    </Tip>
  );
}

/**
 * The step a worktree's branch needs next, as one button. Its chevron has the other steps: one-click
 * ones (git or GitHub does them) and the ones Claude does, marked with Claude's icon. In a narrow
 * toolbar it folds: `all` keeps the step's icon and one short word ("PR", "Merge"), the full words
 * moving to its tip. Where the branch stands is the BranchPill beside the worktree's name.
 */
export function BranchControl({ wsId, branch: plain, fold = 'none', deployFailed, deployLive, afterDeploy }: BranchProps) {
  const branch = withDeploy(plain, deployFailed);
  const api = useApi();
  const { client } = useBeluga();
  const pins = useApp((st) => st.prefs.branchPins ?? {});
  const actions = useActions();
  const [method, setMethod] = useState<MergeMethod>(lastMethod);
  // This worktree's, not the component's: it's the same one when you switch to another worktree.
  const busy = useWsBusy(wsId);
  const [main] = branch.steps;
  const ownerWhy = useStepWhy();
  const mainWhy = ownerWhy(main?.id);
  // Its agent is working (a step it was asked for, or anything else): the main button waits for it,
  // so a second click never starts the same work again. Open PR stays: it only looks.
  const agentWorking = useApp((st) => activityOf(st.log, `ws:${wsId}`).running);
  // Its plan isn't done (BLG-1371): Merge, Land and Create PR wait for it, grayed out like the
  // agent's wait. The plan's milestones run in other worktrees, so this one's agent is often idle.
  const planWait = useApp((st) => unfinishedPlanOf(st.plans, wsId));
  const planHolds = planWait !== undefined && main !== undefined && shipsBranch(main.id);
  const locked = (agentWorking && main !== undefined && main.id !== 'open_pr') || planHolds;
  // Its plan is done but not in main yet: Merge ships the plan's branch (every milestone's work),
  // never this worktree's own branch, which has only the planning conversation's few changes.
  const shipPlan = usePlanShip(useApp((st) => planToShipOf(st.plans, wsId)), wsId);
  const planShips = shipPlan !== undefined && main !== undefined && shipsBranch(main.id);
  const holdsShip = planWait !== undefined || shipPlan !== undefined;
  // A new main step (one just pinned): the button becomes it in one motion (lib/morph-button.ts).
  const button = useRef<HTMLButtonElement>(null);
  useMorphButton(button, main?.id, wsId);
  // A step that can't be taken back runs only when held (lib/hold-confirm.ts): a quick click does nothing.
  const held = holdsToRun(main?.id) && !busy && !locked && !planShips && !mainWhy;
  const hold = useHoldToConfirm(held, () => {
    if (main) run(main);
  });

  const env: StepEnv = { client, api, actions, method, setMethod };
  const run = (step: BranchStep): void => (busy ? undefined : runBranchStep(env, wsId, branch, step));
  const labelOf = (step: BranchStep): string => stepLabel(step, method);
  // While its agent works the ▾ stays (Archive, Delete, Open PR and the pins are still a pick away),
  // without the steps that hand your agent more work: those wait for it, as the main button does.
  const items = branchItems(env, { wsId, branch, pins, busy, locked, holdsShip, ownerWhy, deployLive, afterDeploy });
  if (!main) return null;
  const hidePill = pillHidden(branch, fold);
  // GitHub's colours, which people already read without thinking: green merges, purple is merged,
  // red is something that failed (conflicts, failing checks, a failed deploy) or can't be undone
  // (Delete Worktree, Merge Now skipping checks), blue is the usual next step.
  const red = branch.tone === 'error' || Boolean(main.danger) || main.id === 'investigate_deploy';
  const variant = main.id === 'merge_pr' || main.id === 'merge' || main.id === 'merge_push' ? 'merge' : 'primary';
  const words = busy ? (fold === 'all' ? '…' : 'Working…') : hold.nudged ? (fold === 'all' ? 'Hold' : `Hold to ${shortLabel(main)}`) : fold === 'all' ? shortLabel(main) : labelOf(main);

  if (locked) {
    return (
      <span className={s.wrap} role="group" aria-label={`Branch: ${branch.label}`}>
        {/* The next step, dimmed and still: the tab and the sidebar row already move while it works. */}
        <Tip label={planHolds ? `${labelOf(main)} is ready when the plan “${planWait}” is done` : `${labelOf(main)} is ready when your agent is done · see what it’s doing`}>
          <Button ref={button} size="large" icon={stepIcon(main)} aria-label={fold === 'all' ? labelOf(main) : undefined} aria-disabled="true" className={cx(s.main, s.waiting, items.length > 0 && s.mainSplit)} data-branch-step={main.id} data-agent-working={planHolds ? undefined : ''} data-plan-waiting={planHolds ? '' : undefined} data-tool-ws={wsId} onClick={() => (planHolds ? undefined : actions.run({ type: 'open_ws', id: wsId }))}>
            <span className={s.swap}>{fold === 'all' ? shortLabel(main) : labelOf(main)}</span>
          </Button>
        </Tip>
        {items.length ? (
          <ActionsDropdown items={items} align="end">
            <Button size="large" className={cx(s.more, s.moreWaiting)} aria-label="Other steps for this branch" data-branch-more={wsId}>
              <Icon name="chevronDown" size={11} />
            </Button>
          </ActionsDropdown>
        ) : null}
      </span>
    );
  }

  if (planShips) {
    const plan = shipPlan!;
    return (
      <span className={s.wrap} role="group" aria-label={`Branch: ${branch.label}`}>
        <Tip label={plan.hint}>
          <Button ref={button} size="large" variant={plan.icon === 'merge' ? 'merge' : 'primary'} icon={plan.icon} aria-label={fold === 'all' ? plan.label : undefined} className={cx(s.main, items.length > 0 && s.mainSplit)} disabled={busy} data-branch-step={main.id} data-plan-ship="" data-tool-ws={wsId} onClick={plan.run}>
            <span className={s.swap}>{busy ? (fold === 'all' ? '…' : 'Working…') : plan.label}</span>
          </Button>
        </Tip>
        {items.length ? (
          <ActionsDropdown items={items} align="end">
            <Button size="large" variant={plan.icon === 'merge' ? 'merge' : 'primary'} className={s.more} disabled={busy} aria-label="Other steps for this branch" data-branch-more={wsId}>
              <Icon name="chevronDown" size={11} />
            </Button>
          </ActionsDropdown>
        ) : null}
      </span>
    );
  }

  return (
    <span className={s.wrap} role="group" aria-label={`Branch: ${branch.label}`}>
      <Tip label={mainWhy ?? `${held ? 'Press and hold · ' : ''}${hidePill ? `${branch.detail} · ` : ''}${fold === 'all' ? `${labelOf(main)}: ` : ''}${main.claude ? `Agent · ${main.hint}` : main.hint}`}>
        <Button ref={button} size="large" variant={variant} icon={stepIcon(main)} aria-label={fold === 'all' ? labelOf(main) : undefined} className={cx(s.main, items.length > 0 && s.mainSplit, red && s.mainError, !red && branch.tone === 'merged' && s.mainMerged, held && s.hold, hold.holding && s.holding, hold.nudged && s.nudged)} disabled={busy || Boolean(mainWhy)} data-owner-why={mainWhy} data-branch-step={main.id} data-tool-ws={wsId} data-hold={held ? (hold.holding ? 'filling' : 'ready') : undefined} aria-description={held ? 'Press and hold' : undefined} {...(held ? hold.bind : {})} onClick={held ? undefined : () => run(main)}>
          <span className={s.swap}>{words}</span>
        </Button>
      </Tip>
      {items.length ? (
        <ActionsDropdown items={items} align="end">
          <Button size="large" variant={variant} className={cx(s.more, red && s.mainError, !red && branch.tone === 'merged' && s.mainMerged)} disabled={busy} aria-label="Other steps for this branch" data-branch-more={wsId}>
            <Icon name="chevronDown" size={11} />
          </Button>
        </ActionsDropdown>
      ) : null}
    </span>
  );
}
