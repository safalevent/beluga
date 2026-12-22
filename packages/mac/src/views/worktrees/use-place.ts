import { useMemo, useSyncExternalStore } from 'react';
import type { View } from '@beluga/core/store.js';
import { mayActOn } from '@beluga/factory/owner-rule.js';
import { askedByOf } from '@beluga/shared/asked-by.js';
import { type OwnedLike, meOn } from '@beluga/shared/factory.js';
import { formatBytes } from '@beluga/shared/format.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import type { ActionItem } from '../../components/SpecMenu.js';
import { useFactoryHere } from '../../factory/item/use-factory-item.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { thisComputer, upFirst } from '../../lib/os-words.js';
import { onMachine } from '../../machines/pane-model.js';
import { usePlaceMachines } from '../../machines/places.js';
import { useRemoteSources } from '../../machines/use-remote.js';
import { whereLine } from '../../machines/remote-work.js';
import { type PlaceWorktrees, placeWorktrees } from './worktree-facts.js';

/** The Worktrees page's place: which computer or factory it lists, and whose each worktree is there. */

const line = (w: PlaceWorktrees | undefined): string | undefined => w && [`${w.count} worktree${w.count === 1 ? '' : 's'}`, ...(w.bytes ? [formatBytes(w.bytes)] : []), ...(w.ready ? [`${w.ready} ready to clean up`] : [])].join(' · ');

/** The places to pick from, this computer first; empty with no other computer. The page there is the same page, drawn with that place's screen. */
export function usePlaceMenu(): { readonly name: string; readonly items: readonly ActionItem[] } | undefined {
  const { home, machine } = useBeluga();
  const machines = usePlaceMachines(home);
  const sources = useRemoteSources();
  const projects = useSyncExternalStore(home.store.subscribe, () => home.store.getState().projects);
  const disk = useSyncExternalStore(home.store.subscribe, () => home.store.getState().disk);
  const here = useMemo(() => placeWorktrees(home.store.getState(), Date.now()), [home, projects, disk]);
  if (!machines.length) return undefined;
  const go = (view: View) => () => void home.store.dispatch({ type: 'view', view });
  const own = upFirst(thisComputer());
  const hint = (text: string | undefined) => (text ? { hint: text } : {});
  return {
    name: machines.find((m) => m.id === machine)?.name ?? own,
    items: [
      { label: own, checked: !machine, ...hint(line(here)), onSelect: go({ kind: 'worktrees' }) },
      ...machines.map((m, i): ActionItem => {
        const src = sources.find((x) => x.machine.id === m.id);
        const online = m.status === 'online';
        const was = line(src?.snapshot?.worktrees);
        const text = online ? was : [whereLine({ machine: m, offline: true, ...(src?.at !== undefined ? { at: src.at } : {}) }).replace(`${m.name} · `, ''), was].filter(Boolean).join(' · ');
        return { label: m.name, checked: machine === m.id, disabled: !online, ...(i === 0 ? { separate: true } : {}), ...hint(text), onSelect: go(onMachine(m.id, { kind: 'worktrees' })) };
      }),
    ],
  };
}

export interface Whose {
  /** "You", a member's name. */
  readonly name: string;
  /** You may archive, restore and delete it there. */
  readonly mayAct: boolean;
}

/**
 * On a factory: whose a worktree is, and whether you may act on it (the rule the factory enforces). A
 * worktree a chat works in is its chat's. Undefined off a factory: everything there is yours.
 */
export function useWhose(): ((ws: Workspace) => Whose) | undefined {
  const factory = useFactoryHere();
  const projects = useApp((st) => st.projects);
  return useMemo(() => {
    if (!factory) return undefined;
    const you = meOn(factory);
    const admin = factory.you.role === 'admin';
    const owned = new Map(factory.items.map((it) => [it.item.id, it.owned as OwnedLike] as const));
    const chats = new Map(projects.flatMap((p) => p.workspaces).filter((w) => w.kind === 'chat').map((w) => [w.id, w] as const));
    // Archived ones aren't among a factory's items: who asked for it says whose it was.
    const asker = (ws: Workspace): OwnedLike | undefined => {
      const by = askedByOf(ws.askedBy ?? chats.get(ws.chat ?? '')?.askedBy);
      return by?.kind === 'member' ? { owner: by.id, access: 'open', letIn: [] } : undefined;
    };
    return (ws) => {
      const o = owned.get(ws.id) ?? asker(ws);
      if (!o) return { name: factory.name, mayAct: admin };
      return { name: o.owner === you ? 'You' : (factory.members.find((m) => m.peerId === o.owner)?.name ?? 'A member'), mayAct: mayActOn('workspaces.archive', o, you, admin) };
    };
  }, [factory, projects]);
}
