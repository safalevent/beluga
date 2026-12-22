import type { Access, FactoryItem, FactoryView } from './factory.js';

/**
 * What a factory action changes in what you see (BLG-1676, BLG-1678), shared by the Mac's helper
 * (packages/mac/src/factory/item/optimistic.ts) and the member daemon, which shows a phone's
 * factory actions at once the same way (Machines.callFactory). Browser-safe.
 */

/** What an action changes in the factory's view, by the item's id (chats and worktrees have unique ids). */
export type FactoryChange =
  /** Delete, Archive, Move to another computer: the item goes. */
  | { readonly kind: 'drop'; readonly id: string }
  /** Open, Claimed or Private (Claim and Release of a chat too). */
  | { readonly kind: 'access'; readonly id: string; readonly access: Access }
  /** Claim (`by` you) or Release (no one) of a board task. */
  | { readonly kind: 'task'; readonly key: string; readonly by: string | undefined }
  /** Stop: it isn't running. */
  | { readonly kind: 'stop'; readonly id: string }
  /** Start, Knock, a queue move: nothing to show before the factory answers but that it's pending. */
  | { readonly kind: 'none'; readonly id?: string };

/** The view after a change, as you should see it now. */
export function applyChange(view: FactoryView, change: FactoryChange): FactoryView {
  const mapItems = (fn: (i: FactoryItem) => FactoryItem | undefined): FactoryView => ({ ...view, items: view.items.flatMap((i) => fn(i) ?? []) });
  switch (change.kind) {
    case 'drop':
      return mapItems((i) => (i.item.id === change.id ? undefined : i));
    case 'access':
      return mapItems((i) => (i.item.id === change.id ? { ...i, owned: { ...i.owned, access: change.access } } : i));
    case 'stop':
      return mapItems((i) => (i.item.id === change.id ? { ...i, running: false } : i));
    case 'task':
      return mapItems((i) => (i.tasks?.some((t) => t.key === change.key) ? { ...i, tasks: i.tasks.map((t) => (t.key !== change.key ? t : change.by ? { ...t, claimedBy: change.by } : (({ claimedBy: _c, ...rest }) => rest)(t))) } : i));
    case 'none':
      return view;
  }
}

/** Whether the factory's own view shows the change already. */
export function changeShows(view: FactoryView, change: FactoryChange): boolean {
  const item = 'id' in change && change.id ? view.items.find((i) => i.item.id === change.id) : undefined;
  switch (change.kind) {
    case 'drop':
      return item === undefined;
    case 'access':
      return item === undefined || item.owned.access === change.access;
    case 'stop':
      return item === undefined || !item.running;
    case 'task':
      return view.items.flatMap((i) => i.tasks ?? []).find((t) => t.key === change.key)?.claimedBy === change.by;
    case 'none':
      return true;
  }
}

/**
 * What a factory call changes, from its method and arguments: the same for the factory page's
 * calls and for the factory's own screen (pane-clients). `you`: your peer id there (meOn).
 */
export function changeOf(method: string, args: readonly unknown[], you: string | undefined): FactoryChange {
  const ref = args[1] as { readonly kind?: string; readonly id?: string } | undefined;
  const id = typeof ref?.id === 'string' ? ref.id : undefined;
  switch (method) {
    case 'factory.access.set': {
      const access = args[2];
      return id && (access === 'open' || access === 'claimed' || access === 'private') ? { kind: 'access', id, access } : { kind: 'none' };
    }
    case 'factory.claim':
      if (ref?.kind === 'task' && id) return { kind: 'task', key: id, by: you };
      return id ? { kind: 'access', id, access: 'claimed' } : { kind: 'none' };
    case 'factory.release':
      if (ref?.kind === 'task' && id) return { kind: 'task', key: id, by: undefined };
      return id ? { kind: 'access', id, access: 'open' } : { kind: 'none' };
    // On the factory's own screen: the workspace id comes first.
    case 'workspaces.archive':
    case 'workspaces.remove':
    case 'workspaces.moveDone':
      return typeof args[0] === 'string' ? { kind: 'drop', id: args[0] } : { kind: 'none' };
    default:
      return id ? { kind: 'none', id } : { kind: 'none' };
  }
}
