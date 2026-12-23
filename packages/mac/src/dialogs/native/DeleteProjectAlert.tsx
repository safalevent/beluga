import { Fragment } from 'react';
import { Alert } from '../../components/Alert.js';
import { projectThreadsGo } from '@beluga/shared/threads.js';
import { projectThreads } from '@beluga/ui/thread-tree.js';
import { worktreeOrigin } from '@beluga/workspaces/origin.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { useSlackOffer } from '../../lib/slack-offer.js';
import { sameDeep } from '../../lib/stable.js';
import { count } from './pick.js';

/**
 * Delete Project…: it leaves Beluga, and so do the worktrees Beluga made for it (archived first,
 * so nothing of yours is lost). The project's own folder is never touched: not deleted, not
 * moved to the Trash. Threads that cross into or out of it are named (core/threads/family.ts). It leaves the sidebar at once; the archiving goes on in the background.
 */
export function DeleteProjectAlert({ projectId, close }: { projectId: string; close: () => void }) {
  const api = useApi();
  const project = useApp((st) => st.projects.find((p) => p.id === projectId && p.root));
  const threads = useApp((st) => projectThreads(st, projectId), sameDeep);
  // Its chats are archived with it: the ones from Slack are asked about here too.
  const slack = useSlackOffer(project?.workspaces.filter((w) => w.kind !== 'main' && !w.archived).map((w) => w.id) ?? [], 'archive');
  if (!project) return null;
  const worktrees = project.workspaces.filter((w) => w.kind === 'worktree' && !w.archived && worktreeOrigin(w) === 'beluga').length;
  const remove = (): void => {
    close();
    slack.answer();
    void api.workspaces.removeProject(project.id);
  };
  return (
    <Alert
      icon="alert"
      tone="danger"
      title={`Delete “${project.name}” from Beluga?`}
      message={
        <>
          <p>
            It leaves Beluga: the sidebar, its group and Hidden Projects.
            {worktrees ? (
              <>
                {' '}
                The {count(worktrees, 'worktree')} Beluga made for it {worktrees === 1 ? 'goes' : 'go'} too: archived first, so everything of yours in {worktrees === 1 ? 'it' : 'them'} is kept (uncommitted work included), then {worktrees === 1 ? 'its folder is' : 'their folders are'} removed. Add the project again to restore {worktrees === 1 ? 'it' : 'them'}.
              </>
            ) : null}
          </p>
          {projectThreadsGo(threads.away, threads.guests).map((sentences) => (
            <p key={sentences[0]} data-project-threads="">
              {sentences.map((text, i) => (
                <Fragment key={text}>
                  {i ? ' ' : null}
                  {text}
                </Fragment>
              ))}
            </p>
          ))}
          <p>
            Your project folder <code>{project.root}</code> isn’t touched: nothing in it is deleted or moved to the Trash.
          </p>
        </>
      }
      confirm={{ label: 'Delete from Beluga', destructive: true, onClick: remove }}
      onCancel={close}
    >
      {slack.box}
    </Alert>
  );
}
