import { useMemo } from 'react';
import { useChatFilter } from '../../layout/ChatFilter.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { paneOf } from '../../machines/pane-model.js';
import { RemoteWorkRow, remoteSignalOf } from '../../machines/RemoteRows.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { type FactoryInboxRow, factoryInboxRows, factorySecondLine } from './factory-inbox.js';
import { FactoryTriageTools } from './factory-row-actions.js';
import { factoryGroupsOf } from './factory-groups.js';
import { useSidebarWork } from './use-sidebar-work.js';

export type { FactoryInboxRow } from './factory-inbox.js';

/** Your factory chats, and those you were let in to, for the sidebar's categories, and the one you're in. The place filter applies; while the chat filter is on, only the one you're in shows. */
export function useFactoryInbox(): { readonly rows: readonly FactoryInboxRow[]; readonly here: string | undefined } {
  const { factories, inboxSources, marks } = useSidebarWork();
  const filtered = useChatFilter().on;
  const at = useApp((st) => {
    const { machine, view } = paneOf(st.view);
    return machine && view.kind === 'workspace' ? `${machine}/${view.id}` : undefined;
  });
  const all = useMemo(() => factoryInboxRows(factoryGroupsOf(factories, inboxSources, marks, factoryMachineId), remoteSignalOf), [factories, inboxSources, marks]);
  const isHere = (r: FactoryInboxRow): boolean => at !== undefined && (r.key === at || `${r.node.row.machine.id}/${r.node.row.item.chat}` === at);
  return { rows: filtered ? all.filter(isHere) : all, here: all.find(isHere)?.key };
}

/** One of them in a category: its row under Factories, in two lines (one with Chat rows on One line, by CategorySections' style), with this category's buttons, done on the factory. */
export function FactoryInboxRowView({ row }: { readonly row: FactoryInboxRow }) {
  const { client: home } = useBeluga();
  const { marks } = useSidebarWork();
  const { row: t, worksIn } = row.node;
  return <RemoteWorkRow t={t} indent={0} mark={marks.get(row.key)} signal={row.signal} worksIn={worksIn} second={factorySecondLine(row)} tools={<FactoryTriageTools t={t} category={row.category} home={home} />} />;
}
