import { useMemo } from 'react';
import type { Workspace } from '@beluga/workspaces/types.js';
import { isPlanOwned } from '@beluga/core/plans/owner.js';
import { rowHolders } from '@beluga/core/threads/holder.js';
import { useApp } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import { nestingOf } from '../../layout/nesting.js';
import { Section } from '../../layout/sidebar-parts.js';
import { WorkspaceWithAgents } from '../../layout/SubAgents.js';
import { type RemoteNode, nestRows, placedRows, rowKey } from '../../machines/remote-nesting.js';
import { RemoteTree } from '../../machines/RemoteTree.js';
import { HERE, ME, type Placed, groupRows } from './sidebar-model.js';
import { useSidebarWork } from './use-sidebar-work.js';

/**
 * Group By place or person (BLG-1587): the same chats and worktrees the sidebar lists, under one of
 * the sidebar's own section headers per place (This Mac, each computer, each factory) or per person.
 */

type GroupRow = Placed & ({ readonly key: string; readonly local: Workspace } | { readonly key: string; readonly remote: RemoteNode });

export function GroupedWork() {
  const { sources, projectSources, marks, places, people, filter } = useSidebarWork();
  const local = useApp(
    (st) => {
      const holders = rowHolders(st);
      const { under } = nestingOf(st);
      return st.projects.flatMap((p) => p.workspaces.filter((w) => w.kind !== 'main' && !w.archived && !holders.has(w.id) && !under.has(w.id) && !isPlanOwned(st, w.id)));
    },
    sameDeep,
  );
  const groups = useMemo(() => {
    const listed = new Set(placedRows(sources).map(rowKey));
    const rows: GroupRow[] = [
      ...local.map((w) => ({ key: w.id, place: HERE, person: ME, local: w })),
      ...nestRows(placedRows(projectSources), (r) => listed.has(rowKey(r))).map((remote) => {
        const mark = marks.get(rowKey(remote.row));
        return { key: rowKey(remote.row), place: mark?.place ?? remote.row.machine.id, person: mark?.person ?? ME, remote };
      }),
    ];
    return groupRows(rows, filter, { places, people });
  }, [local, sources, projectSources, marks, places, people, filter]);
  return (
    <>
      {groups.map((g) => (
        <Section key={g.key} id={`group:${filter.group}:${g.key}`} title={g.label} count={g.rows.length}>
          <div data-group-by={filter.group} data-group-key={g.key}>
            {g.rows.map((r) => ('local' in r ? <WorkspaceWithAgents key={r.key} ws={r.local} indent={0} /> : <RemoteTree key={r.key} node={r.remote} indent={0} marks={marks} />))}
          </div>
        </Section>
      ))}
    </>
  );
}
