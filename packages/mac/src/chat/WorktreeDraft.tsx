import { branchRows, shortBranch, shortBranches } from '@beluga/shared/branch-label.js';
import { PLASTIC_OWN_BRANCH, PLASTIC_PENDING } from '@beluga/shared/copy-choice.js';
import { THIS_COMPUTER } from '@beluga/shared/assistant.js';
import type { AgentRef } from '@beluga/protocol.js';
import type { Effort } from '@beluga/shared/settings-schema.js';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Select, type SelectOption } from '../components/Select.js';
import { Tip } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import s from './draft.module.css';
import { baseChoice, liveBaseChoice, pruneBaseChoice, rememberBase } from './base-choice.js';
import { landTarget, landsByDefault, type WhenDonePick, type WhenDoneProject } from '@beluga/shared/when-done.js';
import { rememberLand } from './land-choice.js';
import { CopyField } from './CopyField.js';
import { TaskNameField } from './TaskNameField.js';
import { useProjectIcon } from '../lib/projects.js';
import type { CopyKind } from '@beluga/shared/worktree-copy.js';

/** What a new worktree starts from and is called (empty name: Beluga names it from the task). */
export interface WorktreeChoice {
  /** Unset: your last pick in this project (BLG-1034), else its default branch. */
  readonly base?: string;
  readonly name: string;
  /** Its own agent (the composer's picker, BLG-446); unset: your default. */
  readonly agent?: AgentRef;
  /** Its own model and effort, picked in its box ('auto': its agent decides); unset: Settings'. Never changes Settings. */
  readonly model?: string;
  readonly effort?: Effort | 'auto';
  /**
   * Straight to main (BLG-973): its work lands on its base in the main folder as its agent finishes. Unset: the project's When done default, else Settings'.
   * 'pending': a Plastic project's pending changes mode (docs/plastic.md); unset there: the project's setting first.
   */
  readonly land?: ThenPick;
  /** An instant or a full copy, picked for this one (BLG-1051). Unset: as the project's setting says. */
  readonly copy?: CopyKind;
  /** A task on the board (its key), picked in the Name field: the worktree starts on it, named after it. */
  readonly task?: string;
}

export type ThenPick = boolean | 'pending';
type ThenProject = (WhenDoneProject & { readonly id: string }) | undefined;

/** Where a new worktree's work goes: picked in its box, else the Plastic project's setting (pending changes), else the project's When done default, else Settings' (`global`). */
export function thenOf(land: ThenPick | undefined, project: ThenProject, global: WhenDonePick | undefined): Then {
  const native = Boolean(project?.plastic?.native);
  if (land === 'pending') return native ? 'pending' : 'branch';
  if (land === undefined && native && project?.plastic?.pendingChanges) return 'pending';
  return (land ?? landsByDefault(project, global)) ? 'land' : 'branch';
}

/**
 * What a new worktree is started with for its Then: always said, so the daemon's When done default never
 * stands in for what this box showed. A Plastic project's also says whether it keeps pending changes.
 */
export function thenOpts(land: ThenPick | undefined, project: ThenProject, global: WhenDonePick | undefined): { land: boolean; pending?: boolean } {
  const then = thenOf(land, project, global);
  return { land: then === 'land', ...(project?.plastic?.native ? { pending: then === 'pending' } : {}) };
}

/** The branch this new worktree starts from: picked in its box, else your last pick in the project (unset: its default). */
export const baseOf = (choice: WorktreeChoice, projectId: string): string | undefined => choice.base ?? baseChoice(projectId);

export { landTarget };

type Then = 'branch' | 'land' | 'pending';

/** The When done pick on each project's new worktree page, so its title and empty page say what the task gets (B22-52). */
const thenPicks = new Map<string, ThenPick | undefined>();
const thenHeard = new Set<() => void>();
export function noteThenPick(projectId: string, land: ThenPick | undefined): void {
  if (thenPicks.get(projectId) === land) return;
  thenPicks.set(projectId, land);
  thenHeard.forEach((f) => f());
}
const hearThen = (f: () => void): (() => void) => (thenHeard.add(f), () => void thenHeard.delete(f));

/** What a new worktree page says it makes: a pending changes task works in the main folder, with no branch or folder of its own. */
export function useDraftWords(projectId: string | undefined): { readonly subtitle: string; readonly detail: string } {
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  const land = useSyncExternalStore(hearThen, () => (projectId ? thenPicks.get(projectId) : undefined));
  const global = useApp((st) => st.prefs.whenDone);
  if (project && thenOf(land, project, global) === 'pending')
    return {
      subtitle: `No branch or folder of its own: your agent works in ${project.name}’s main folder, on your pending changes`,
      detail: 'Describe the task below. Your agent works in your main folder, with your pending changes, and starts right away. You check its work in when you choose.',
    };
  return { subtitle: 'Its own branch and folder; your agent starts on your task right away', detail: 'Describe the task below. Beluga makes a branch and a folder for it from the branch you pick, and your agent starts right away.' };
}

/** A new worktree page's subtitle, as useDraftWords says it. */
export function DraftWorktreeSubtitle({ projectId }: { projectId: string }) {
  return <>{useDraftWords(projectId).subtitle}</>;
}

/** The field's name: it picks what happens each time the agent finishes, not something now. */
export const WHEN_DONE = 'When done';

/**
 * What happens to its work each time its agent finishes: it stays on its branch (you ship it), or it
 * goes straight to the base. The same two names as the branch control's land_off / land_on.
 * A Plastic project also offers Pending changes in the main folder.
 */
export function thenOptions(into: string, plastic = false, name = shortBranch(into)): Array<SelectOption<Then>> {
  if (plastic)
    return [
      { value: 'branch', label: 'Stay on its branch', icon: 'branch', description: `${PLASTIC_OWN_BRANCH}. Nothing reaches ${into} until you merge it` },
      { value: 'land', label: `Straight to ${name}`, icon: 'merge', description: `Checked in and merged into ${into}` },
      { value: 'pending', label: 'Pending changes', icon: 'commit', description: `${PLASTIC_PENDING} on ${into}. You check them in` },
    ];
  return [
    // short: what the button shows (and is sized to), so the row stays one compact line; the menu keeps the full words.
    { value: 'branch', label: 'Stay on its branch', short: 'On its branch', icon: 'branch', description: `Nothing reaches ${into} until you open a PR or merge it from the branch button` },
    { value: 'land', label: `Straight to ${into} on ${THIS_COMPUTER}`, short: `Straight to ${into}`, icon: 'merge', description: `It still works in its own worktree. Each time it finishes, Beluga commits its work to ${into} in your main folder. No PR. You push when you’re ready` },
  ];
}

/** The When done field's hover tip, in the words of what the project's tasks are on (git or Plastic). */
export const thenTip = (plastic = false): string =>
  plastic
    ? 'What happens each time the agent finishes. On its branch or straight to it, the agent works in a workspace of its own; with pending changes, in your main folder'
    : 'What happens each time the agent finishes. Either way it works in a worktree of its own, never in your main folder. You can change this later from the branch button';

/**
 * The top of the message box for a new worktree: which project, the branch it starts from
 * (a pop-up, searchable when there are many) and an optional name or board task. The words below are Claude's first message.
 */
export function WorktreeDraft({ projectId, choice, onChange }: { projectId: string; choice: WorktreeChoice; onChange: (c: WorktreeChoice) => void }) {
  const api = useApi();
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  // The project's own app icon or logo; none: no icon at all.
  const icon = useProjectIcon(projectId);
  const [branches, setBranches] = useState<{ base: string; branches: readonly string[] }>();
  useEffect(() => {
    let alive = true;
    setBranches(undefined);
    api.workspaces.branches(projectId).then(
      (b) => alive && b && setBranches(b),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [projectId]);
  useEffect(() => {
    if (branches) pruneBaseChoice(projectId, branches.branches);
  }, [projectId, branches]);
  const fallback = branches?.base ?? project?.base;
  const base = choice.base ?? liveBaseChoice(projectId, branches?.branches) ?? fallback ?? '';
  const options = branches?.branches.length ? branches.branches : base ? [base] : [];
  // A pending changes task works in the main folder as it is: no branch to start from, nothing copied.
  const whenDone = useApp((st) => st.prefs.whenDone);
  const inMain = thenOf(choice.land, project, whenDone) === 'pending';
  return (
    <div className={s.draft} role="group" aria-label="New worktree">
      <span className={s.project}>
        {icon ? <img className={s.projectIcon} src={icon} alt="" width={16} height={16} draggable={false} /> : null}
        {project?.name ?? 'Project'}
      </span>
      {inMain ? null : <label className={s.field}>
        <span className={s.fieldLabel}>Based on</span>
        <Tip label={base.startsWith('/') ? `The branch the new one starts from: ${base}` : "The branch the new one starts from (origin branches are fetched first, so it's the latest)"}>
          <Select className={s.select} size="small" mono label="Based on" value={base} onChange={(b) => {
              rememberBase(projectId, b, fallback);
              onChange({ ...choice, base: b });
            }} options={branchOptions(options, branches?.base)} searchPlaceholder="Find a branch" />
        </Tip>
      </label>}
      <TaskNameField
        projectId={projectId}
        name={choice.name}
        task={choice.task}
        onName={(name) => onChange({ ...choice, name })}
        onTask={(task) => {
          const { task: _was, ...rest } = choice;
          onChange(task ? { ...rest, task, name: '' } : rest);
        }}
      />
      <ThenField projectId={projectId} base={base} land={choice.land} onChange={(land) => onChange({ ...choice, land })} branches={options} />
      {inMain ? null : <CopyField projectId={projectId} copy={choice.copy} onChange={(copy) => onChange({ ...choice, copy })} />}
    </div>
  );
}

/**
 * "When done": where a new worktree's work goes each time its agent finishes, Stay on its branch or
 * Straight to main (BLG-973). The pick is the project's When done default (Project Settings), and the branch control changes
 * it later. Both new-worktree boxes have it (this one and the project's home).
 */
export function ThenField({ projectId, base, land, onChange, branches }: { projectId: string; base: string; land: ThenPick | undefined; onChange: (land: ThenPick) => void; branches?: readonly string[] }) {
  const into = landTarget(base);
  // Named as the Based on picker names it: two branches with the same own name show a parent (B22-12).
  const at = branches?.indexOf(into) ?? -1;
  const name = at >= 0 ? (shortBranches(branches!)[at] ?? shortBranch(into)) : shortBranch(into);
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  const global = useApp((st) => st.prefs.whenDone);
  const api = useApi();
  const plastic = Boolean(project?.plastic?.native);
  const then = thenOf(land, project, global);
  return (
    <label className={s.field}>
      <span className={s.fieldLabel}>{WHEN_DONE}</span>
      <Tip label={thenTip(plastic)}>
        <Select
          className={s.select}
          size="small"
          label={WHEN_DONE}
          value={then}
          onChange={(v) => {
            // Remembered as the project's When done default (Project Settings), which chats and board tasks follow too.
            // Pending changes is the Plastic project's own setting there: not remembered here.
            if (v !== 'pending' && project) rememberLand(api, project, global, v);
            onChange(v === 'pending' ? 'pending' : v === 'land');
          }}
          options={thenOptions(into, plastic, name)}
          searchable={false}
        />
      </Tip>
    </label>
  );
}

/** The branches a worktree can start from, for the Based on pop-up: the default one says so. */
export function branchOptions(branches: readonly string[], base: string | undefined): Array<SelectOption<string>> {
  return branchRows(branches).map((row) => ({ ...row, ...(row.value === base ? { badge: 'default' } : {}) }));
}
