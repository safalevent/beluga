import { useMemo } from 'react';
import type { ActionItem } from '../../components/SpecMenu.js';
import { IconButton } from '../../components/ui.js';
import { useChatFilter } from '../../layout/ChatFilter.js';
import side from '../../layout/Sidebar.module.css';
import { toast, useApp, useBeluga } from '../../lib/beluga.js';
import { machineClientOf } from '../../machines/pane-clients.js';
import { paneOf } from '../../machines/pane-model.js';
import { RemoteWorkRow, remoteSignalOf } from '../../machines/RemoteRows.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { type FactoryInboxRow, factoryInboxRows } from './factory-inbox.js';
import { factoryGroupsOf } from './factory-groups.js';
import { useSidebarWork } from './use-sidebar-work.js';

export type { FactoryInboxRow } from './factory-inbox.js';

/** Your factory chats for the sidebar's categories, and the one you're in. The place filter applies; while the chat filter is on, only the one you're in shows. */
export function useFactoryInbox(): { readonly rows: readonly FactoryInboxRow[]; readonly here: string | undefined } {
  const { factories, projectSources, marks } = useSidebarWork();
  const filtered = useChatFilter().on;
  const at = useApp((st) => {
    const { machine, view } = paneOf(st.view);
    return machine && view.kind === 'workspace' ? `${machine}/${view.id}` : undefined;
  });
  const all = useMemo(() => factoryInboxRows(factoryGroupsOf(factories, projectSources, marks, factoryMachineId), remoteSignalOf), [factories, projectSources, marks]);
  const isHere = (r: FactoryInboxRow): boolean => at !== undefined && (r.key === at || `${r.node.row.machine.id}/${r.node.row.item.chat}` === at);
  return { rows: filtered ? all.filter(isHere) : all, here: all.find(isHere)?.key };
}

/** One of them in a category: its row under Factories, with Settle (or Un-settle), done on the factory. */
export function FactoryInboxRowView({ row }: { readonly row: FactoryInboxRow }) {
  const { client: home } = useBeluga();
  const { marks } = useSidebarWork();
  const { row: t, worksIn } = row.node;
  const settled = row.category === 'settled';
  const change = (): void => {
    const there = machineClientOf(t.machine.id);
    if (!there) return toast(home, `${t.machine.name} is offline`, 'warn');
    const channel = `ws:${t.item.chat ?? t.item.id}`;
    void (settled ? there.api.triage.unsettle(channel) : there.api.triage.settle(channel)).catch((err: unknown) => toast(home, err instanceof Error ? err.message : String(err), 'error'));
  };
  // As on this computer's rows, a chat at work can't settle. A factory with the categories off refuses it (core/triage/service.ts), and an offline one can't be asked.
  const can = !t.offline && row.category !== 'working' && machineClientOf(t.machine.id)?.store.getState().prefs.chatCategories === true;
  const icon = settled ? 'inbox' : 'check';
  const word = settled ? 'Un-settle' : 'Settle';
  const items: ActionItem[] = can ? [{ label: word, icon, onSelect: change }] : [];
  const tools = can ? (
    <span className={side.hoverTools}>
      <IconButton size="small" icon={icon} label={`${word} ${t.item.name}`} onClick={(e) => (e.stopPropagation(), change())} />
    </span>
  ) : null;
  return <RemoteWorkRow t={t} indent={0} mark={marks.get(row.key)} signal={row.signal} worksIn={worksIn} tools={tools} items={items} />;
}
