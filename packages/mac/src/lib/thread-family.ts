import type { AppState } from '../../../../src/core/store.js';
import { familyIds } from '../../../../src/core/threads/family.js';

export { type ThreadFamily, threadFamily } from '../../../../src/ui/thread-tree.js';

/** Which picked chats get their own call: a thread under another picked chat goes with that chat, so it gets none. */
export function batchCalls(st: Pick<AppState, 'projects'>, ids: readonly string[]): readonly string[] {
  const all = st.projects.flatMap((p) => p.workspaces);
  const covered = new Set(ids.flatMap((id) => familyIds(all, id)));
  return ids.filter((id) => !covered.has(id));
}
