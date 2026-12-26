import type { KeyboardEvent } from 'react';
import type { BranchTone } from '@beluga/core/branch-state.js';
import { findWorkspace, severalWorktreesOf } from '@beluga/ui/workspace-models.js';
import { shortBranch } from '@beluga/shared/branch-label.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { Select } from '../../components/Select.js';
import { cx } from '../../components/ui.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import type { PanelTab } from '../../lib/panel-model.js';
import { filesWsOf, pickWorktree, usePanelRuntime } from '../../lib/panel.js';
import { sameDeep } from '../../lib/stable.js';
import { toolbarActions } from '../toolbar-actions.js';
import s from './panel.module.css';

/** The tabs that are about one worktree's folder and branch: these follow the pick. */
export const PICKED_TABS: ReadonlySet<PanelTab> = new Set(['changes', 'history', 'files']);

/** Up to this many worktrees each have a row; more are a pop-up button, so the files keep their room. */
const ROWS_MAX = 4;

interface WorktreeRow {
  readonly id: string;
  readonly projectId: string;
  readonly project: string;
  /** Its branch, as a label writes it ("beluga/fix-typos"). */
  readonly branch: string;
  /** Its name among the chat's others (severalWorktreesOf). */
  readonly name: string;
  readonly state: string;
  readonly tone: BranchTone;
  /** Its pull request, or its commits when the state doesn't count them. */
  readonly work?: string;
  /** Why the state is what it is, for the tip. */
  readonly detail?: string;
}

/**
 * Which worktree of a chat Changes, History and Files are about, at their top: a row for each, with
 * where it stands, and a click to switch. Only for a chat with several.
 */
export function WorktreePicker({ chatId }: { chatId: string }) {
  const { client } = useBeluga();
  usePanelRuntime((r) => r.picked);
  const shown = useApp(filesWsOf);
  const rows = useApp((st) => {
    const chat = findWorkspace(st.projects, chatId);
    if (chat?.kind !== 'chat') return [];
    return severalWorktreesOf(st.projects, chat).map(({ ws, project, name }): WorktreeRow => {
      const branch = toolbarActions(st, ws).branch;
      const ahead = ws.status?.ahead ?? 0;
      const commits = ahead && !/commit|changeset/.test(branch?.label ?? '') ? `${ahead} ${ws.plasticTask ? 'changeset' : 'commit'}${ahead === 1 ? '' : 's'}` : undefined;
      const work = branch?.pr ? `PR #${branch.pr.number}` : commits;
      return { id: ws.id, projectId: ws.projectId, project, branch: shortBranch(ws.branch ?? ws.name), name, state: branch?.label ?? 'No changes yet', tone: branch?.tone ?? 'muted', ...(work ? { work } : {}), ...(branch ? { detail: branch.detail } : {}) };
    });
  }, sameDeep);
  if (!rows.length) return null;
  const pick = (id: string): void => pickWorktree(client.store.getState().projects, id);
  if (rows.length > ROWS_MAX) {
    return (
      <div className={s.worktreePick}>
        <Select size="small" width="full" label="Worktree" value={shown ?? ''} options={rows.map((r) => ({ value: r.id, label: `${r.project} · ${r.branch}`, description: r.state }))} note={`+${rows.length - 1} more`} onChange={pick} />
      </div>
    );
  }
  return <WorktreeRows rows={rows} shown={shown} onPick={pick} />;
}

function WorktreeRows({ rows, shown, onPick }: { rows: readonly WorktreeRow[]; shown: string | undefined; onPick: (id: string) => void }) {
  // All in one project: it is said once, above, and a row is its branch. Else each row says its project.
  const project = rows.every((r) => r.projectId === rows[0]!.projectId) ? rows[0]! : undefined;
  const at = Math.max(0, rows.findIndex((r) => r.id === shown));
  // The arrows pick as they move, as in any radio group.
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (at + step + rows.length) % rows.length;
    onPick(rows[next]!.id);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div className={s.worktreeRows}>
      {project ? (
        <div className={s.worktreesIn}>
          <ProjectIcon id={project.projectId} name={project.project} size={13} />
          <span className={s.rowName}>
            {project.project} · {rows.length} worktrees
          </span>
        </div>
      ) : null}
      <div role="radiogroup" aria-label="Worktree" onKeyDown={onKey}>
        {rows.map((r, i) => (
          <button key={r.id} type="button" role="radio" aria-checked={r.id === shown} tabIndex={i === at ? 0 : -1} className={cx(s.row, s.worktreeRow, r.id === shown && s.rowOn)} title={`${r.project} · ${r.branch}${r.detail ? `\n${r.detail}` : ''}`} data-worktree-pick={r.id} onClick={() => onPick(r.id)}>
            {project ? null : <ProjectIcon id={r.projectId} name={r.project} size={13} />}
            <span className={s.rowName}>{project ? r.branch.replace(/^beluga\//, '') : r.name}</span>
            {r.work ? <span className={s.worktreeWork}>{r.work}</span> : null}
            <span className={s.worktreeState} data-tone={r.tone}>
              {r.state}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
