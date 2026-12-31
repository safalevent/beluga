import { useState } from 'react';
import type { ChatPr, PullRequest } from '@beluga/core/work-store.js';
import { chatWorktreesOf, findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { Tip, cx } from '../components/ui.js';
import { DeployPill } from '../deploy/DeployPill.js';
import { useDeployOf } from '../deploy/use-deploy.js';
import { CheckList } from '../dialogs/native/PullRequestSheet.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { checksShown, loadChecksFolds, saveChecksFold } from '../lib/pr-checks-fold.js';
import { usePrefs } from '../lib/prefs.js';
import { projectColor } from '../lib/row-colors.js';
import { sameDeep } from '../lib/stable.js';
import { ChecksButton } from './PrStrip.js';
import s from './pr-strip.module.css';



function Row({ chatId, row, project }: { chatId: string; row: ChatPr; project: string }) {
  const actions = useActions();
  const colors = usePrefs().rowColors;
  const { deploy, refresh } = useDeployOf(row);
  const [, setFolded] = useState(0);
  const { pr } = row;
  const foldKey = `${chatId}:${row.repo}#${pr.number}`;
  const runs = pr.checkRuns ?? [];
  const open = pr.state === 'OPEN';
  const shown = open && runs.length > 0 && checksShown(loadChecksFolds()[foldKey], pr.checks);
  const toggle = (): void => {
    saveChecksFold(foldKey, { open: !shown, checks: pr.checks });
    setFolded((n) => n + 1);
  };
  return (
    <>
      <div className={s.row} data-chat-pr={pr.number} data-pr-state={pr.state}>
        <Tip label="Open the pull request on GitHub">
          <button type="button" className={s.main} onClick={() => actions.openLink({ kind: 'url', url: pr.url })}>
            <ProjectIcon id={row.projectId} name={project} size={14} color={projectColor(colors, row.projectId)} />
            <span className={s.project}>{project}</span>
            <Icon name={pr.state === 'MERGED' ? 'merge' : 'pr'} size={13} />
            <span className={s.number}>#{pr.number}</span>
            <span className={s.title}>{pr.title}</span>
          </button>
        </Tip>
        {pr.state === 'OPEN' ? (
          <ChecksButton pr={pr} shown={shown} onToggle={toggle} />
        ) : deploy ? (
          <DeployPill wsId={chatId} deploy={deploy} pr={pr} projectId={row.projectId} into={row.into} refresh={refresh} />
        ) : (
          <span className={cx(s.status, pr.state === 'MERGED' && s.ok)}>{pr.state === 'MERGED' ? `Merged into ${row.into}` : 'Closed'}</span>
        )}
      </div>
      {shown ? <CheckList checks={runs} summary={false} /> : null}
    </>
  );
}

/**
 * Above a chat that works on existing pull requests (core/chat-prs.ts): each one's project, the pull
 * request and its live checks, then, once merged, the pipeline on the merge commit. The pull request
 * of a worktree the chat works in is left out: the toolbar shows it.
 */
export function ChatPrStrip({ chatId }: { chatId: string }) {
  const rows = useApp((st) => {
    // Another computer of yours on an older Beluga sends none.
    const all = st.chatPrs?.[chatId];
    const chat = all?.length ? findWorkspace(st.projects, chatId) : undefined;
    if (!all || !chat) return [];
    const own = new Set(chatWorktreesOf(st.projects, chat).map((w) => st.prs[w.id]?.url));
    return all.filter((r) => !own.has(r.pr.url)).map((row) => ({ row, project: st.projects.find((p) => p.id === row.projectId)?.name ?? row.repo }));
  }, sameDeep);
  if (!rows.length) return null;
  return (
    <div className={s.strip} data-chat-prs={rows.length}>
      {[...rows].reverse().map(({ row, project }) => (
        <Row key={`${row.repo}#${row.pr.number}`} chatId={chatId} row={row} project={project} />
      ))}
    </div>
  );
}
