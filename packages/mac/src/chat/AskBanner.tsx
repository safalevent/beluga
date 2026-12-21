import { activityOf, findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../components/Icon.js';
import { Dot } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import s from './ask.module.css';

/**
 * What asking for a change does in a main folder's chat, as it is now: the chat gets a
 * worktree, at once or after asking you (Settings › Agent, core/move-question.ts).
 */
export function useChangeWords(): string {
  return useApp((st) => (st.prefs.moveToWorktree === 'ask' ? 'Ask for a change and Beluga asks you before this chat gets a worktree.' : 'Ask for a change and this chat gets a worktree of its own.'));
}

/**
 * Above the message box of a chat in a project's main folder: only while it's the conversation
 * where your agent brings main up to date. Otherwise a main folder's chat looks like any chat;
 * asking for a change gives it a worktree (core/agent-host.ts work_in_project).
 */
export function AskBanner({ wsId }: { wsId: string }) {
  const sync = useApp((st) => findWorkspace(st.projects, wsId)?.purpose === 'sync_main');
  const running = useApp((st) => activityOf(st.log, `ws:${wsId}`).running);
  return sync ? <SyncBanner wsId={wsId} running={running} /> : null;
}

/**
 * A conversation where Claude brings main up to date ("Let Claude handle it" on the project
 * home): that one run may sync git in the main folder; afterwards it's a plain chat again.
 */
function SyncBanner({ wsId, running }: { wsId: string; running: boolean }) {
  // A Plastic project's run syncs Plastic, not (only) git (B22-69).
  const plastic = useApp((st) => st.projects.find((p) => p.workspaces.some((w) => w.id === wsId))?.plastic);
  const may = plastic?.native
    ? 'it may only bring Plastic’s new changesets in here (cm update) and resolve what clashes with your pending changes. It keeps your changes and checks nothing in.'
    : plastic
      ? 'it may only sync git and Plastic here (fetch, merge, cm update, resolve conflicts). It keeps your changes, checks in only what main’s commits changed, and never pushes.'
      : 'it may only sync git here (fetch, merge or rebase, stash, resolve conflicts). It keeps your changes and never pushes.';
  return (
    <div className={s.wrap}>
      <div className={s.banner} role="note" aria-label={running ? 'Your agent is updating main' : 'Updating main'}>
        {running ? <Dot tone="claude" live /> : <Icon name="download" size={13} className={s.icon} />}
        <span className={s.text}>
          {running ? (
            <>
              <span className={s.lead}>Your agent is updating main</span> — {may}
            </>
          ) : (
            <>
              <span className={s.lead}>Updating main</span> — your agent’s update run is over; from here on this chat is questions only.
            </>
          )}
        </span>
      </div>
    </div>
  );
}
