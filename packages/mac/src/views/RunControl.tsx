import { findWorkspace, nameAmongWorktrees } from '@beluga/ui/workspace-models.js';
import { Button, Tip } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { runButton, runRunning } from '../lib/commands.js';
import { runTargetOf, usePanelRuntime } from '../lib/panel.js';
import { shortcutKeys } from '../lib/shortcuts.js';
import { sameDeep } from '../lib/stable.js';

/**
 * Run's place: a quiet button in the terminal's bar, Stop while it runs. A chat runs the worktree
 * its panel shows (its changes, not the main folder's); with several, the tip says which.
 */
export function RunControl({ wsId }: { wsId: string }) {
  const actions = useActions();
  // Another worktree picked in the panel: it's that one's Run now.
  usePanelRuntime((r) => r.picked);
  const run = useApp((st) => {
    const ws = findWorkspace(st.projects, wsId);
    const button = ws && runButton(st, ws);
    if (!ws || !button) return undefined;
    const target = runTargetOf(st, ws);
    const name = nameAmongWorktrees(st.projects, target);
    return { on: runRunning(st, target.id), hint: button.hint, where: name ? ` · ${name}` : '' };
  }, sameDeep);
  if (!run) return null;
  return (
    <Tip label={`${run.on ? 'Stop the run command' : run.hint}${run.where}`} keys={shortcutKeys('ws-run')}>
      <Button size="small" variant="quiet" icon={run.on ? 'stop' : 'play'} data-run={run.on ? 'on' : 'off'} onClick={() => actions.run({ type: 'ws', id: wsId, action: run.on ? 'stop_run' : 'run' })}>
        {run.on ? 'Stop' : 'Run'}
      </Button>
    </Tip>
  );
}
