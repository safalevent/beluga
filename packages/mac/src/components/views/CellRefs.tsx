import { type MouseEvent, type ReactNode, useMemo } from 'react';
import { type CellRef, splitCellRefs } from '@beluga/shared/render/cell-refs.js';
import type { AppState } from '@beluga/core/store.js';
import { useApp } from '../../lib/beluga.js';
import { ChatChip, PlanChip, TaskKeyChip, WorktreeChip } from '../../tasks/TaskRef.js';
import v from './views.module.css';

/**
 * A text cell that names tasks, worktrees, plans or chats (`task:BLG-12`, `worktree:wt-…`): each
 * one is its chip, the words around it stay words. A ref to nothing here (another board's task, a
 * worktree on someone else's Mac) stays as written, never a "not found" pill in a row of data.
 * A click on a chip opens it, not the row.
 */
export function CellText({ text, full, fallback }: { text: string; full: boolean; fallback: ReactNode }) {
  const pieces = useMemo(() => splitCellRefs(text), [text]);
  if (!pieces.some((p) => 'ref' in p)) return <>{fallback}</>;
  const stop = (e: MouseEvent): void => e.stopPropagation();
  return (
    <span className={full ? v.wrapText : v.refCell}>
      {pieces.map((p, i) =>
        'ref' in p ? (
          <span key={i} className={v.refChip} onClick={stop}>
            <RefChip el={p.ref} raw={p.raw} />
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </span>
  );
}

function RefChip({ el, raw }: { el: CellRef; raw: string }) {
  switch (el.kind) {
    case 'task':
      // The row says what it is: the key and its status, the title on hover.
      return <TaskKeyChip taskKey={el.key} />;
    case 'worktree':
      return <Known raw={raw} found={(s) => s.projects.some((p) => p.workspaces.some((w) => w.id === el.id))} chip={<WorktreeChip id={el.id} />} />;
    case 'plan':
      return <Known raw={raw} found={(s) => s.plans.plans.some((p) => p.id === el.id)} chip={<PlanChip id={el.id} />} />;
    case 'chat':
      return <ChatChip target={el.ref} raw={raw} fallback={raw} />;
  }
}

function Known({ raw, found, chip }: { raw: string; found: (s: AppState) => boolean; chip: ReactNode }) {
  const here = useApp(found);
  return <>{here ? chip : raw}</>;
}
