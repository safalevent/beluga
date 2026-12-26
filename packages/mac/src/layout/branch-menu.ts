import { type BranchKind, type BranchState, type BranchStep, type BranchStepId, pinKinds } from '@beluga/core/branch-state.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { THIS_COMPUTER } from '@beluga/shared/assistant.js';
import type { GitTrouble } from '@beluga/shared/git-trouble.js';
import { updateWords } from '@beluga/shared/update-words.js';
import type { MergeMethod } from '@beluga/workspaces/pr.js';
import type { IconName } from '../components/Icon.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { rememberMethod } from '../dialogs/native/PullRequestSheet.js';
import type { Actions } from '../lib/actions.js';
import { type GitRetry, showGitTrouble } from '../lib/git-trouble.js';
import { MERGE_METHODS } from '../lib/pr-checks.js';
import { openSheet } from '../lib/sheets.js';
import { askSlackFirst } from '../lib/slack-offer.js';
import { attemptStep } from '../lib/step-attempt.js';
import { askBeforeWork } from '../lib/work-confirm.js';
import { shipsBranch } from './plan-hold.js';

/**
 * A worktree's branch steps: what each does, and the menu that lists them. The branch button of one
 * worktree (BranchControl) and the one button of a chat's several (SeveralControl) both use these.
 */

export interface StepEnv {
  readonly client: SocketClient;
  readonly api: SocketClient['api'];
  readonly actions: Actions;
  /** How a pull request merges here: the way you picked last. */
  readonly method: MergeMethod;
  readonly setMethod: (method: MergeMethod) => void;
}

const STEP_ICON: Partial<Record<BranchStep['id'], IconName>> = { merge_pr: 'merge', merge: 'merge', merge_push: 'up', land: 'merge', land_on: 'merge', land_off: 'branch', checkin_pending: 'commit', finish: 'check', merge_auto: 'clock', cancel_auto: 'x', update_branch: 'refresh', mark_ready: 'check', open_pr: 'pr', continue_after_merge: 'branch', archive: 'archive', delete: 'x', commit: 'commit', pr: 'pr', pr_draft: 'pr', pr_original: 'pr', pr_own: 'pr', push: 'up', push_main: 'up', plastic_review: 'pr', update_main: 'download', rerun_checks: 'refresh' };

export const stepIcon = (step: BranchStep): IconName => (step.claude ? 'claude' : (STEP_ICON[step.id] ?? 'branch'));

export const stepLabel = (step: BranchStep, method: MergeMethod): string => (step.id === 'merge_pr' ? (MERGE_METHODS.find((m) => m.method === method)?.label ?? step.label) : step.label);

// A step that didn't go says so, with Fix with Your Agent (BLG-1428): no button fails in silence.
const attemptIn = ({ client }: StepEnv, wsId: string) => (step: { readonly id: string; readonly label: string }, work: () => Promise<unknown>): void => void attemptStep(client, wsId, step, work);

// Couldn't reach GitHub (gh logged out, no network): its card says why and how to fix it, and that's its answer.
const gitHubIn = (wsId: string) => <T extends { readonly ok: boolean; readonly trouble?: GitTrouble }>(out: T | undefined, retry: GitRetry): T | undefined => (showGitTrouble(wsId, out, retry) ? undefined : out);

function mergePr(env: StepEnv, wsId: string, step: BranchStep, how: MergeMethod, mode?: 'auto' | 'admin'): void {
  env.setMethod(how);
  rememberMethod(how);
  // GitHub's new state shows here; a merge that didn't go says why.
  askSlackFirst(env.client, wsId, step.label.replace(/…$/, ''), () => attemptIn(env, wsId)(step, async () => gitHubIn(wsId)(await env.api.workbench.mergePr(wsId, { method: how, ...(mode ? { [mode]: true } : {}) }), 'none')));
}

/** What a step that needs nothing asked does in one worktree: its button, and one click for several, both call this. */
export function callStep(api: StepEnv['api'], wsId: string, id: BranchStepId, method: MergeMethod): Promise<unknown> {
  switch (id) {
    case 'merge_pr':
      return api.workbench.mergePr(wsId, { method });
    case 'merge_auto':
      return api.workbench.mergePr(wsId, { method, auto: true });
    case 'pr':
      return api.workbench.quickPr(wsId, {});
    case 'push':
      return api.workbench.pushPr(wsId);
    case 'rerun_checks':
      return api.workbench.rerunChecks(wsId);
    case 'update_branch':
    case 'mark_ready':
      return api.workbench.prStep(wsId, id === 'mark_ready' ? 'ready' : 'update_branch');
    case 'land':
      return api.workspaces.land(wsId);
    case 'update_main':
      return updateMain(api, wsId);
    default:
      return Promise.reject(new Error(`${id} asks first, so it runs in one worktree at a time`));
  }
}

/** After a merge on GitHub: main in the main folder catches up. */
async function updateMain(api: StepEnv['api'], wsId: string): Promise<void> {
  const words = updateWords(await api.git.updateMain(wsId));
  if (!words.ok) throw new Error(words.text);
}

/** Take a step, as its button or its menu row does. */
export function runBranchStep(env: StepEnv, wsId: string, branch: BranchState, step: BranchStep): void {
  const { client, api, actions, method } = env;
  const attempt = attemptIn(env, wsId);
  const viaGitHub = gitHubIn(wsId);
  switch (step.id) {
    case 'merge_pr':
      return mergePr(env, wsId, step, method);
    case 'merge_auto':
      return mergePr(env, wsId, step, method, 'auto');
    case 'merge_admin':
      return mergePr(env, wsId, step, method, 'admin');
    case 'cancel_auto':
      return attempt(step, () => api.workbench.cancelMergeWhenReady(wsId));
    case 'push':
      // Straight to GitHub; trouble reaching it opens its card (Try Again just says it's set up).
      return attempt(step, async () => viaGitHub(await api.workbench.pushPr(wsId), 'none'));
    case 'rerun_checks':
      return attempt(step, async () => viaGitHub(await api.workbench.rerunChecks(wsId), 'none'));
    case 'update_branch':
    case 'mark_ready':
      return attempt(step, async () => viaGitHub(await api.workbench.prStep(wsId, step.id === 'mark_ready' ? 'ready' : 'update_branch'), 'none'));
    case 'resolve_pr':
    case 'fix_checks':
    case 'continue_after_merge':
    case 'investigate_deploy':
      return askBeforeWork(wsId, step.id);
    case 'open_pr':
    case 'pr_claude':
    case 'pr_custom':
      // With your agent: the sheet, for anything extra for this one (or nothing).
      return actions.run({ type: 'ws', id: wsId, action: 'pr' });
    case 'pr':
    case 'pr_draft':
      // Straight to GitHub, no Claude in between (one that didn't go says why; trouble reaching GitHub opens its card).
      return attempt(step, async () => viaGitHub(await api.workbench.quickPr(wsId, step.id === 'pr_draft' ? { draft: true } : {}), step.id === 'pr_draft' ? 'pr_draft' : 'pr'));
    case 'pr_original':
      // Into the fork's original (BLG-727): pushed to the fork, opened there for its maintainers.
      return attempt(step, async () => viaGitHub(await api.workbench.quickPr(wsId, { original: true }), 'pr_original'));
    case 'pr_own':
      // A fork's PR that can't be pushed to (BLG-948): a branch and pull request of your own. Once
      // it's yours, trying again is a plain Create PR.
      return attempt(step, async () => viaGitHub(await api.workbench.quickPr(wsId, { own: true }), 'pr'));
    case 'merge_push':
      // The merge sheet is the confirmation: it says main goes to origin too.
      return askBeforeWork(wsId, 'merge_push');
    case 'land':
      // Straight to main, now: committed into the main folder only (not pushed); a line in its chat says how it went.
      return askSlackFirst(client, wsId, step.label.replace(/…$/, ''), () => attempt(step, () => api.workspaces.land(wsId)));
    case 'checkin_pending':
      // Pending changes mode: the comment is asked, then the task's files in the main folder are checked in; how it went is a toast.
      return openSheet({ kind: 'checkin_pending', wsId, into: branch.into });
    case 'push_main':
      // Main goes to origin; how it went is a line in its chat, and one that didn't go opens the alert.
      return attempt(step, () => api.git.pushMain(wsId));
    case 'plastic_review':
      // A Plastic project's pull request: checked in to its own child branch, reviewed in Plastic; one that didn't go opens the alert.
      return attempt(step, () => api.git.plasticReview(wsId));
    case 'finish':
      // The project's own last step: its tasks move, or its agent is asked; one that didn't go opens the alert.
      return attempt(step, () => api.workspaces.finish(wsId));
    case 'update_main':
      return attempt(step, () => updateMain(api, wsId));
    case 'land_on':
    case 'land_off':
      return attempt(step, () => api.workspaces.setLandOnBase(wsId, step.id === 'land_on'));
    default:
      return actions.run({ type: 'ws', id: wsId, action: step.id });
  }
}

export interface MenuOf {
  readonly wsId: string;
  readonly branch: BranchState;
  readonly pins: Readonly<Partial<Record<BranchKind, BranchStepId>>>;
  /** A step of it is under way: nothing in its menu runs until that ends. */
  readonly busy: boolean;
  /** Its agent works, or its plan isn't done: without the steps that hand your agent more work. */
  readonly locked: boolean;
  /** Its plan ships it: without the steps that ship its own branch. */
  readonly holdsShip: boolean;
  /** Why a step isn't yours to take (a factory's, owned by someone else). */
  readonly ownerWhy: (id: string | undefined) => string | undefined;
  readonly deployLive?: boolean | undefined;
  readonly afterDeploy?: 'archive' | 'delete' | undefined;
}

/** The menu's rows for one worktree: every step its branch has, their pins, and where its work goes. */
export function branchItems(env: StepEnv, { wsId, branch, pins, busy, locked, holdsShip, ownerWhy, deployLive, afterDeploy }: MenuOf): ActionItem[] {
  const { api, method } = env;
  const attempt = attemptIn(env, wsId);
  const run = (step: BranchStep): void => (busy ? undefined : runBranchStep(env, wsId, branch, step));
  const labelOf = (step: BranchStep): string => stepLabel(step, method);
  const [main] = branch.steps;

  // Every step carries a pin (BLG-1260): the pinned one is this state's main button, from now on and
  // in every worktree in this state. The menu keeps its usual order, the main step in it too, so
  // pinning another doesn't move the rows under your pointer. Its pin pressed again unpins it.
  const pinned = main !== undefined && pins[branch.kind] === main.id;
  const pinAll = (id: BranchStepId | undefined): void => {
    const next: Partial<Record<BranchKind, BranchStepId>> = { ...pins };
    for (const k of pinKinds(branch.kind)) {
      if (id) next[k] = id;
      else delete next[k];
    }
    void api.session.setPrefs({ branchPins: next });
  };
  const pinOf = (step: BranchStep): ActionItem['pin'] => {
    // Fix Deploy leads only while a deploy failed: nothing to pin.
    if (branch.menu.length < 2 || step.id === 'investigate_deploy' || main?.id === 'investigate_deploy') return undefined;
    const leads = step.id === main?.id;
    // Pinned, but another step leads while work is left (Commit before a pinned Merge, Continue After
    // Merge before a pinned Archive or Delete, core/branch-state.ts): it shows pinned, so pressing it never looks like it did nothing.
    const waits = !leads && main !== undefined && pins[branch.kind] === step.id;
    const on = leads || waits;
    const onLabel = waits && main ? `Pinned · ${labelOf(main).replace(/…$/, '')} leads while work is left · press to unpin` :pinned ? 'Pinned as the main button · press to unpin' : 'This is the main button';
    return { on, label: 'Make this the main button', onLabel, onPin: () => (waits || (leads && pinned) ? pinAll(undefined) : leads ? undefined : pinAll(step.id)) };
  };
  // Squash, merge commit or rebase: picking one merges that way (and is remembered).
  const methods: ActionItem[] = main?.id === 'merge_pr' ? MERGE_METHODS.map((m) => ({ label: m.label, hint: m.hint, checked: m.method === method, ...(m.method === method && main ? { pin: pinOf(main) } : {}), onSelect: () => mergePr(env, wsId, main, m.method) })) : [];
  // Where its work goes when the agent finishes is a setting, not a step: its own submenu, with the
  // choice checked, never a row that reads like "send it to main now".
  const landSteps = branch.menu.filter((x) => x.id === 'land_on' || x.id === 'land_off');
  const landing = landSteps.some((x) => x.id === 'land_off');
  // With the ways to merge listed (Squash, merge commit, rebase), they stand for the main step.
  const listed = (methods.length ? branch.menu.filter((x) => x.id !== main?.id) : branch.menu).filter((x) => !landSteps.includes(x));
  const whenDone: ActionItem[] = landSteps.length
    ? [
        {
          label: 'When Your Agent Finishes',
          icon: 'branch',
          separate: true,
          onSelect: () => undefined,
          submenu: [
            // One with no branch of its own reads "Work on a Branch" (B2-164): the step's own label.
            { label: landing ? landSteps[0]!.label : 'Stay on Its Branch', hint: landing ? landSteps[0]!.hint : `Nothing reaches ${branch.into} until you open a PR or merge it`, checked: !landing, onSelect: () => (landing ? requestAnimationFrame(() => run(landSteps[0]!)) : undefined) },
            { label: `Straight to ${branch.into} on ${THIS_COMPUTER}`, hint: `Each time it finishes, its work is committed to ${branch.into} in your main folder. Nothing is pushed`, checked: landing, onSelect: () => (landing ? undefined : requestAnimationFrame(() => run(landSteps[0]!))) },
          ],
        },
      ]
    : [];
  // While the deploy after its merge runs, Archive and Delete can wait for it: each is a submenu,
  // Now or When the Deploy Succeeds (core/ci/after-deploy.ts). A failed deploy keeps the worktree.
  const wait = (then: 'archive' | 'delete' | null): void =>
    attempt({ id: 'after_deploy', label: then ? `${then === 'archive' ? 'Archive' : 'Delete'} When the Deploy Succeeds` : 'Stop Waiting for the Deploy' }, () => api.ci.afterDeploy(wsId, then));
  const afterDeployMenu = (step: BranchStep): ActionItem[] | undefined => {
    if (step.id !== 'archive' && step.id !== 'delete') return undefined;
    const then = step.id;
    const on = afterDeploy === then;
    if (!deployLive && !on) return undefined;
    const pin = pinOf(step);
    return [
      { label: then === 'archive' ? 'Archive Now' : 'Delete Now…', hint: step.hint, icon: stepIcon(step), ...(step.danger ? { danger: true } : {}), ...(pin ? { pin } : {}), onSelect: () => requestAnimationFrame(() => run(step)) },
      {
        label: 'When the Deploy Succeeds',
        hint: `Beluga waits for the deploy, then ${then === 'archive' ? 'archives it' : 'deletes it (work that would be lost makes it archive instead)'}. If the deploy fails, it stays here and its chat says what failed`,
        icon: 'clock',
        checked: on,
        onSelect: () => (on ? undefined : wait(then)),
      },
      ...(on ? [{ label: 'Don’t Wait', hint: 'Keeps it here after the deploy', icon: 'x' as const, separate: true, onSelect: () => wait(null) }] : []),
    ];
  };
  // While its agent works the ▾ stays (Archive, Delete, Open PR and the pins are still a pick away),
  // without the steps that hand your agent more work: those wait for it, as the main button does.
  return [
    ...(holdsShip ? [] : methods),
    ...listed.filter((step) => !(locked && step.claude) && !(holdsShip && shipsBranch(step.id))).map((step, i) => {
      const pin = pinOf(step);
      const submenu = afterDeployMenu(step);
      const label = afterDeploy === step.id ? `${labelOf(step).replace(/…$/, '')} After Deploy` : labelOf(step);
      const why = ownerWhy(step.id);
      return { label, hint: why ?? (step.claude ? `Agent · ${step.hint}` : step.hint), icon: stepIcon(step), ...(why ? { disabled: true } : {}), ...(step.danger ? { danger: true } : {}), ...(pin && !submenu ? { pin } : {}), ...(submenu ? { submenu } : {}), separate: i === 0 && methods.length > 0, onSelect: () => (submenu ? undefined : requestAnimationFrame(() => run(step))) };
    }),
    ...whenDone,
  ];
}
