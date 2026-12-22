import { chatWorktreesOf, findWorkspace, stateOf } from '@beluga/ui/workspace-models.js';
import { handmadeIn } from '@beluga/core/threads/family.js';
import { useActions } from '../lib/actions.js';
import { Icon } from '../components/Icon.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { showWorktree } from '../lib/panel.js';
import { sameDeep } from '../lib/stable.js';
import { Panel } from './inspector-parts.js';
import { BranchControl } from './BranchControl.js';
import { toolbarActions } from './toolbar-actions.js';
import s from './Inspector.module.css';

/**
 * Info › Worktrees: the worktrees a chat works in (its working folder first), each with its project,
 * branch, where it stands and its next step (the same control as in the chat's header).
 */
export function WorktreesSection({ id }: { id: string }) {
  const { client } = useBeluga();
  const actions = useActions();
  const rows = useApp(
    (st) => {
      const chat = findWorkspace(st.projects, id);
      if (chat?.kind !== 'chat') return [];
      return chatWorktreesOf(st.projects, chat).map((w, i) => {
        const branch = toolbarActions(st, w).branch;
        return { ws: w, project: st.projects.find((p) => p.id === w.projectId)?.name ?? '', state: stateOf(st, w, 0), branch, next: branch?.steps[0]?.label, primary: i === 0 };
      });
    },
    (a, b) => sameDeep(a, b, 3),
  );
  // Made by hand in the chat's folder: no row in the sidebar, so this is the way to them.
  const handmade = useApp((st) => handmadeIn(st.projects.flatMap((p) => p.workspaces), id).map((w) => ({ id: w.id, name: w.name, state: stateOf(st, w, 0) })), sameDeep);
  const count = rows.length + handmade.length;
  if (!count) return null;
  return (
    <Panel title={count === 1 ? 'Worktree' : `Worktrees · ${count}`}>
      {rows.map((r) => (
        <div key={r.ws.id} className={s.worktreeRow} data-worktree-row={r.ws.id}>
          <div className={s.worktreeHead}>
            <Icon name="branch" size={12} />
            <button type="button" className={s.worktreeName} title="Show its files" onClick={() => showWorktree(client.store.getState(), r.ws.id, 'files')}>
              {r.project} · {(r.ws.branch ?? r.ws.name).split('/').pop()}
            </button>
            {r.primary && rows.length > 1 ? <span className={s.worktreeTag}>Working folder</span> : null}
          </div>
          <div className={s.worktreeLine}>
            <span className={s[`tone_${r.state.tone}`]}>{r.state.label}</span>
            {r.next ? <span> · Next: {r.next}</span> : null}
          </div>
          {r.branch ? <BranchControl wsId={r.ws.id} branch={r.branch} fold="all" /> : null}
        </div>
      ))}
      {handmade.map((w) => (
        <div key={w.id} className={s.worktreeRow} data-worktree-row={w.id}>
          <div className={s.worktreeHead}>
            <Icon name="branch" size={12} />
            <button type="button" className={s.worktreeName} title="Open it" onClick={() => actions.run({ type: 'open_ws', id: w.id })}>
              {w.name}
            </button>
            <span className={s.worktreeTag}>Made by hand</span>
          </div>
          <div className={s.worktreeLine}>
            <span className={s[`tone_${w.state.tone}`]}>{w.state.label}</span>
          </div>
        </div>
      ))}
    </Panel>
  );
}
