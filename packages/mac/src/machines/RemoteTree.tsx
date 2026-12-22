import { type CSSProperties, useMemo } from 'react';
import under from '../layout/subagents.module.css';
import { useApp } from '../lib/beluga.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import type { FactoryMark } from '../factory/sidebar/sidebar-model.js';
import { paneOf } from './pane-model.js';
import { type RemoteFold, RemoteWorkRow, remoteSignalOf } from './RemoteRows.js';
import { type RemoteNode, rowKey, shownFolded, signalWith } from './remote-nesting.js';

/**
 * A chat on another computer or a factory with the worktrees it started as tasks under it, drawn as this Mac's are
 * (layout/SubAgents.tsx): one step in, on a line down from the chat, folded by the arrow in its gutter.
 */
export function RemoteTree({ node, indent, marks, inProject }: { readonly node: RemoteNode; readonly indent: number; readonly marks: ReadonlyMap<string, FactoryMark>; readonly inProject?: string | undefined }) {
  const { folded: keys } = usePrefs();
  const key = `remote-worktrees:${rowKey(node.row)}`;
  const folded = keys.includes(key);
  const here = useApp((st) => {
    const { machine, view } = paneOf(st.view);
    return machine && view.kind === 'workspace' ? `${machine}/${view.id}` : undefined;
  });
  const count = node.children.length;
  const fold = useMemo<RemoteFold | undefined>(
    () => (count ? { open: !folded, count, toggle: () => setPrefs({ folded: folded ? keys.filter((k) => k !== key) : [...keys, key] }) } : undefined),
    [count, folded, keys, key],
  );
  const shown = folded ? shownFolded(node, here, remoteSignalOf) : node.children;
  const mark = marks.get(rowKey(node.row));
  return (
    <>
      <RemoteWorkRow t={node.row} indent={indent} mark={mark} inProject={inProject} signal={signalWith(node, folded, remoteSignalOf)} worksIn={node.worksIn} {...(fold ? { fold } : {})} />
      {shown.length ? (
        <div role="group" aria-label={`Worktrees of ${node.row.item.name}`} className={under.familyRows} style={{ '--guide-x': `${16 + indent * 14}px` } as CSSProperties}>
          {shown.map((k) => (
            <RemoteTree key={rowKey(k.row)} node={k} indent={indent + 1} marks={marks} inProject={inProject} />
          ))}
        </div>
      ) : null}
    </>
  );
}
