import type { ChatCategory } from '@beluga/core/triage/model.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { IconButton } from '../../components/ui.js';
import side from '../../layout/Sidebar.module.css';
import { laterText, laterTimes, settledText, toolsOf } from '../../layout/row-triage-actions.js';
import { toast } from '../../lib/beluga.js';
import { offerPutBack } from '../../lib/undo-away.js';
import { machineClientOf } from '../../machines/pane-clients.js';
import type { RemoteWorkspace, Tagged } from '../../machines/remote-work.js';
import type { FactoryMark } from './sidebar-model.js';
import { awayFactory, changeLater, offerCancel, putAwayLater } from './change-later.js';

/**
 * What you do to a chat or worktree on a factory from its row (your own, or one you were let in to,
 * for you alone), as on this computer's rows:
 * Remind Me Later, Settle and their way back, and Keep. Done and saved on the factory, so it's the
 * same after a restart and on your other computers. While it's away, Settle waits here (change-later.ts).
 */

type Row = Tagged<RemoteWorkspace>;
type Api = SocketClient['api'];

/** Do it on the factory; what it refuses is said on this computer's window. */
function ask(home: SocketClient, t: Row, what: (api: Api, channel: string) => Promise<unknown>): void {
  const there = machineClientOf(t.machine.id);
  if (!there) return toast(home, `${t.machine.name} is offline`, 'warn');
  void what(there.api, `ws:${t.item.chat ?? t.item.id}`).catch((err: unknown) => toast(home, err instanceof Error ? err.message : String(err), 'error'));
}

const reachable = (t: Row): boolean => !t.offline && !awayFactory(t.machine.id) && machineClientOf(t.machine.id) !== undefined;

/** Settle or Un-settle: there now, or kept here until the factory is back. */
function sort(home: SocketClient, t: Row, change: 'settle' | 'unsettle'): void {
  const id = t.item.chat ?? t.item.id;
  if (change === 'unsettle') return reachable(t) ? ask(home, t, DO.unsettle) : changeLater(home, t.machine.id, id, change);
  if (reachable(t)) putAway(home, t, (api, channel) => api.triage.settle(channel), settledText(t.item.name));
  else putAwayLater(home, t.machine.id, id, change, settledText(t.item.name));
}

/** Settle or Remind Me Later there, with Undo for a few seconds. */
function putAway(home: SocketClient, t: Row, act: (api: Api, channel: string) => Promise<unknown>, text: string): void {
  ask(home, t, async (api, channel) => {
    const change = await act(api, channel);
    const there = machineClientOf(t.machine.id);
    // The link went meanwhile: this computer keeps the settle, and answers just "done".
    if (change === true) offerCancel(home, t.machine.id, channel.slice(3), 'settle', text);
    else if (there) offerPutBack(there, new Map([[channel, change]]), text, { home });
  });
}

const DO = {
  unsettle: (api: Api, channel: string) => api.triage.unsettle(channel),
  wake: (api: Api, channel: string) => api.triage.wake(channel),
};

const laterItems = (home: SocketClient, t: Row): ActionItem[] => laterTimes((until) => putAway(home, t, (api, channel) => api.triage.snooze(channel, until), laterText(t.item.name, until)));

/** The row's buttons on hover, in the Inbox and the lists beside it. */
export function FactoryTriageTools({ t, category, home }: { readonly t: Row; readonly category: ChatCategory; readonly home: SocketClient }) {
  // Away: Settle and its way back wait for it here; a reminder is the factory's to ring.
  const tools = toolsOf(category).filter((x) => reachable(t) || x === 'settle' || x === 'unsettle');
  const button = (kind: keyof typeof DO | 'settle', icon: 'check' | 'eye' | 'inbox', label: string) =>
    tools.includes(kind) ? <IconButton size="small" icon={icon} label={label} onClick={(e) => (e.stopPropagation(), kind === 'wake' ? ask(home, t, DO.wake) : sort(home, t, kind))} /> : null;
  return (
    <span className={side.hoverTools}>
      {tools.includes('snooze') ? (
        <ActionsDropdown items={laterItems(home, t)}>
          <IconButton size="small" icon="clock" label={`Remind me later about ${t.item.name}`} onClick={(e) => e.stopPropagation()} />
        </ActionsDropdown>
      ) : null}
      {button('settle', 'check', `Settle ${t.item.name}`)}
      {button('wake', 'eye', `Show ${t.item.name} again now`)}
      {button('unsettle', 'inbox', `Un-settle ${t.item.name}`)}
    </span>
  );
}

/** The same in its right-click menu, wherever the row shows. Settle only while you sort your chats (Settings › Sidebar categories): else no list shows it. */
export function factoryTriageItems(home: SocketClient, t: Row, category: ChatCategory): ActionItem[] {
  const settle: ActionItem =
    category === 'settled'
      ? { label: 'Un-settle', icon: 'inbox', onSelect: () => sort(home, t, 'unsettle') }
      : { label: 'Settle', icon: 'check', ...(category === 'working' ? { disabled: true, hint: 'Settle it when its turn ends' } : {}), onSelect: () => sort(home, t, 'settle') };
  const sorts = home.store.getState().prefs.chatCategories ? [settle] : [];
  if (!reachable(t)) return sorts;
  return [
    category === 'snoozed'
      ? { label: 'Show Again Now', icon: 'eye', separate: true, onSelect: () => ask(home, t, DO.wake) }
      : { label: 'Remind Me Later', icon: 'clock', separate: true, submenu: laterItems(home, t), onSelect: () => undefined },
    ...sorts,
  ];
}

/** Keep on the factory, or Stop Keeping: its cleanup leaves a kept one alone (a chat's worktrees too). */
export function keepItem(home: SocketClient, t: Row, mark: FactoryMark): ActionItem[] {
  if (!reachable(t)) return [];
  const keep = (on: boolean) => () => ask(home, t, (api) => api.workspaces.setStay(t.item.id, on));
  return [
    mark.keptAsked
      ? { label: 'Stop Keeping', icon: 'pin', hint: 'Cleanup may archive it again', onSelect: keep(false) }
      : { label: `Keep on ${mark.factoryName}`, icon: 'pin', hint: 'Cleanup leaves it alone', onSelect: keep(true) },
  ];
}
