import { findWorkspace, severalWorktreesOf } from '@beluga/ui/workspace-models.js';
import { shortBranch } from '@beluga/shared/branch-label.js';
import { Select } from '../../components/Select.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import type { PanelTab } from '../../lib/panel-model.js';
import { filesWsOf, pickWorktree, usePanelRuntime } from '../../lib/panel.js';
import { sameDeep } from '../../lib/stable.js';
import { toolbarActions } from '../toolbar-actions.js';
import s from './panel.module.css';

/** The tabs that are about one worktree's folder and branch: these follow the pick. */
export const PICKED_TABS: ReadonlySet<PanelTab> = new Set(['changes', 'history', 'files']);

/**
 * Which worktree of a chat Changes, History and Files are about, at their top: its project and
 * branch, and where each one stands in the list. Only for a chat with several.
 */
export function WorktreePicker({ chatId }: { chatId: string }) {
  const { client } = useBeluga();
  usePanelRuntime((r) => r.picked);
  const shown = useApp(filesWsOf);
  const options = useApp((st) => {
    const chat = findWorkspace(st.projects, chatId);
    if (chat?.kind !== 'chat') return [];
    return severalWorktreesOf(st.projects, chat).map(({ ws, project }) => ({
      value: ws.id,
      label: `${project} · ${shortBranch(ws.branch ?? ws.name)}`,
      description: toolbarActions(st, ws).branch?.label ?? 'No changes yet',
    }));
  }, sameDeep);
  if (!options.length) return null;
  return (
    <div className={s.worktreePick}>
      <Select size="small" width="full" label="Worktree" value={shown ?? ''} options={options} onChange={(id) => pickWorktree(client.store.getState().projects, id)} />
    </div>
  );
}
