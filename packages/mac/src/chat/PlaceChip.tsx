import type { Workspace } from '@beluga/workspaces/types.js';
import { useOwnerWhy } from '../factory/item/use-factory-item.js';
import { useContinueOn } from '../machines/continue-on.js';
import { type SwitchControl, toOf } from '../machines/switch-on-send.js';
import { RunsOnLabel } from './RunsOn.js';
import { ChatRunsOn, RunsOnSwitch } from './RunsOnSwitch.js';

interface Props {
  readonly ws: Workspace | undefined;
  /** Its own picker: it moves with your next message. */
  readonly switching: SwitchControl | undefined;
  /** Its agent is at work now: a move waits for its turn to end. */
  readonly busy: boolean;
}

/**
 * Where a chat that is there already runs, in its box (BLG-1694), and the places it can continue
 * on. A pick moves nothing until your next message (BLG-1721), as a worktree's. Someone else's chat
 * on a factory shows only where it runs, and why it stays there.
 */
export function PlaceChip({ ws, switching, busy }: Props) {
  const { why } = useOwnerWhy('move');
  const move = useContinueOn(ws, switching ? { onPick: (target, arrive) => switching.pick(toOf(target), arrive) } : {});
  if (why) return <RunsOnLabel inBox tip={why} />;
  if (!switching) return <RunsOnLabel inBox />;
  if (ws?.kind !== 'chat') return <RunsOnSwitch control={switching} busy={busy} />;
  // A pick whose place went offline still shows, with its ✕.
  if (!move || (move.disabled && !switching.pending)) return <RunsOnLabel inBox {...(move?.hint ? { tip: move.hint } : {})} />;
  return <ChatRunsOn control={switching} busy={busy} items={move.submenu ?? []} />;
}
