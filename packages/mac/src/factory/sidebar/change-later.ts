import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { FactoryView } from '@beluga/shared/factory.js';
import type { LaterChange } from '@beluga/shared/factory-later.js';
import { openSheet } from '../../lib/sheets.js';
import { toast } from '../../lib/beluga.js';
import { showUndo } from '../../lib/undo.js';
import { MOVED, archivedWords } from '../../lib/undo-away.js';
import { machineClientOf } from '../../machines/pane-clients.js';
import { currentFactories } from '../join/factories.js';

/**
 * Settle, Archive and Delete on a factory that can't be reached (src/machines/factory-later.ts): this
 * computer's Beluga keeps them, the rows change at once, and the factory gets them when it's back.
 */

/** The factory on this computer's id, while it can't be reached. */
export const awayFactory = (machine: string): FactoryView | undefined => currentFactories().find((f) => f.id.startsWith(machine) && !f.online);

const say = (home: SocketClient) => (err: unknown): void => toast(home, err instanceof Error ? err.message : String(err), 'error');

export const changeLater = (home: SocketClient, machine: string, id: string, change: LaterChange): void => void home.call('machines.later.add', machine, id, change).catch(say(home));

export const undoLater = (home: SocketClient, machine: string, id: string): void => void home.call('machines.later.cancel', machine, id).catch(say(home));

/** Settle or Archive kept for it, with Undo for a few seconds: what waited before waits again. */
export function putAwayLater(home: SocketClient, machine: string, id: string, change: 'settle' | 'archive', text: string): void {
  const waited = awayFactory(machine)?.later?.find((l) => l.id === id && !l.sent)?.change;
  changeLater(home, machine, id, change);
  offerCancel(home, machine, id, change, text, waited);
}

/** Undo of a change that waits here for the factory. If it came back and took it, it's undone there. */
export function offerCancel(home: SocketClient, machine: string, id: string, change: 'settle' | 'archive', text: string, waited?: LaterChange): void {
  const undo = async (): Promise<void> => {
    if ((await home.call('machines.later.cancel', machine, id)) === true) return waited && changeLater(home, machine, id, waited);
    const there = machineClientOf(machine);
    if (!there) return toast(home, 'The factory took it already, and it can’t be reached now.', 'warn');
    if (change === 'archive') await there.api.workspaces.restore(id, { undo: true, stay: true });
    else if ((await there.api.triage.undo(`ws:${id}`)) !== true) toast(home, MOVED, 'warn');
  };
  showUndo(text, () => void undo().catch(say(home)), { bar: true });
}

/** Archive… or Delete… while it's away: its files can't be looked at now, so the question says what happens when it's back. */
export function askLater(home: SocketClient, machine: string, factory: string, item: { readonly id: string; readonly name: string }, action: 'archive' | 'delete'): void {
  const news = `If something new happened in it by then, ${factory} leaves it and Beluga tells you.`;
  openSheet({
    kind: 'confirm',
    title: `${action === 'delete' ? 'Delete' : 'Archive'} “${item.name}”?`,
    ...(action === 'archive' ? { icon: 'archive' as const } : {}),
    message:
      action === 'delete'
        ? `It goes from your lists now, and ${factory} deletes it when it’s back. If it has work that is nowhere else, ${factory} archives it instead. ${news}`
        : `It goes from your lists now, and ${factory} archives it when it’s back. ${news}`,
    confirm: action === 'delete' ? 'Delete' : 'Archive',
    destructive: action === 'delete',
    run: () => (action === 'archive' ? putAwayLater(home, machine, item.id, action, archivedWords(item.name)) : changeLater(home, machine, item.id, action)),
  });
}
