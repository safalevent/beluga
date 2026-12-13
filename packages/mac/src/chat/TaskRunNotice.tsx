import { memo } from 'react';
import { findIssue } from '@beluga/core/board/model.js';
import { TASK_RUN_WORDS, type TaskRunMark, taskRunText, taskRunTone } from '@beluga/shared/task-run-notice.js';
import { Icon, type IconName } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { useTaskActions } from '../tasks/use-tasks.js';
import n from './task-run.module.css';

const ICON: Readonly<Record<ReturnType<typeof taskRunTone>, IconName>> = { ok: 'check', error: 'alert', warn: 'hand', muted: 'stop' };

/**
 * A task this chat started ended its run or asks something (BLG-1258): Beluga's event, said as a
 * sentence ("Add auth to the payment routes finished its run"), with who sent it under it and
 * one way on: Open Worktree. The task's name opens the task. Never a message from a person.
 * A notice saved before it knew its worktree finds it through the task.
 */
export const TaskRunNotice = memo(function TaskRunNotice({ mark }: { mark: TaskRunMark }) {
  const issue = useApp((s) => findIssue(s.board, mark.key));
  const worktree = useApp((s) => {
    const id = mark.worktree ?? issue?.worktrees.at(-1);
    return id && s.projects.some((p) => p.workspaces.some((w) => w.id === id)) ? id : undefined;
  });
  const { open } = useTaskActions();
  const actions = useActions();
  const tone = taskRunTone(mark.outcome);
  return (
    <div className={n.notice} data-task-run={mark.outcome} data-task-key={mark.key} role="status" aria-label={`Beluga: ${taskRunText(mark)}`}>
      <span className={cx(n.mark, n[`tone_${tone}`])} aria-hidden="true">
        <Icon name={ICON[tone]} size={12} />
      </span>
      <div className={n.words}>
        <div className={n.what}>
          {issue ? (
            <button type="button" className={n.task} onClick={() => open(issue)} title={`Open ${issue.key}`}>
              {issue.title}
            </button>
          ) : (
            <span className={n.task}>{mark.key}</span>
          )}{' '}
          {TASK_RUN_WORDS[mark.outcome]}
        </div>
        <div className={n.by}>
          {issue ? `${issue.key} · ` : ''}A task this chat started · sent by Beluga
        </div>
      </div>
      {worktree ? (
        <button type="button" className={n.go} onClick={() => actions.run({ type: 'open_ws', id: worktree })}>
          Open Worktree
          <Icon name="arrowRight" size={11} />
        </button>
      ) : null}
    </div>
  );
});
