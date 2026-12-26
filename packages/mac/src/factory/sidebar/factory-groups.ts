// Relative, not @beluga: the root's tests and typecheck read this file too.
import { awayLine } from '@beluga/shared/factory-away.js';
import { thisComputer } from '../../lib/os-words.js';
import type { FactoryView } from '../../../../../src/shared/factory.js';
import type { RemoteSource } from '../../machines/remote-work.js';
import { type RemoteNode, nestRows, placedRows, rowKey } from '../../machines/remote-nesting.js';
import { type FactoryMark, ME } from './sidebar-model.js';

/**
 * The sidebar's Factories section (BLG-1629), as plain data: one group per factory you're in, with
 * your items there (Mine) and other members' (Others', folded by default). A factory's items stay out
 * of your own Chats and Projects unless you ask for them there. No DOM (tests/factory-sidebar-model.test.ts).
 */

/** The section's own fold, and each factory's, in the window's folded list (like any sidebar section). */
export const FACTORIES_SECTION = 'factories';
export const factoryFoldKey = (id: string): string => `factory:${id}`;
/** Others' starts folded: this key in the folded list means it's open. */
export const othersOpenKey = (id: string): string => `factory-others-open:${id}`;

/** Whether a factory's Others' is open: folded until you open it. */
export const othersOpen = (folded: readonly string[], id: string): boolean => folded.includes(othersOpenKey(id));

/** The folded list with one key turned the other way. */
export const toggled = (folded: readonly string[], key: string): string[] => (folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key]);

export interface FactoryGroup {
  readonly factory: FactoryView;
  /** The computer the factory is (its rows open there); none while no screen of it is open yet. */
  readonly machine?: string;
  /** Your chats and worktrees there, each with the worktrees under it. */
  readonly mine: readonly RemoteNode[];
  /** Everyone else's, one flat row each: what started what is their own business. */
  readonly others: readonly RemoteNode[];
  /** Those of others' that let you in, as whole jobs: in your categories too, never under Mine. */
  readonly letIn: readonly RemoteNode[];
}

/** A tree's rows, each on its own. */
const flat = (n: RemoteNode): RemoteNode[] => [{ ...n, children: [] }, ...n.children.flatMap(flat)];

/** A factory's chats and worktrees, as `factorySource` turned them, split into yours and others'. */
export function factoryGroupsOf(
  factories: readonly FactoryView[],
  sources: readonly RemoteSource[],
  marks: ReadonlyMap<string, FactoryMark>,
  machineOf: (f: FactoryView) => string,
): FactoryGroup[] {
  return factories.map((factory) => {
    const machine = machineOf(factory);
    const src = sources.find((s) => s.machine.id === machine);
    if (!src) return { factory, mine: [], others: [], letIn: [] };
    // Your job is your chat with the worktrees under it. Other members' rows aren't nested.
    const jobs = nestRows(placedRows([src]));
    const isMine = (n: RemoteNode): boolean => (marks.get(rowKey(n.row))?.person ?? ME) === ME;
    const rest = jobs.filter((n) => !isMine(n)).flatMap(flat);
    const isLetIn = (n: RemoteNode): boolean => marks.get(rowKey(n.row))?.letIn === true;
    const letIn = jobs.filter((n) => !isMine(n)).flatMap((n) => (isLetIn(n) ? [n] : flat(n).filter(isLetIn)));
    return { factory, machine, mine: [...jobs.filter(isMine), ...rest.filter(isMine)], others: rest.filter((n) => !isMine(n)), letIn };
  });
}

/** A factory's chats outside a project, as factorySource names them (remote-work.ts CHATS). */
const FACTORY_CHATS = 'chats';

/**
 * Your own lists' sources (project-work-both-places): a factory's project work stays under its
 * project (with the factory's mark) and in the factory's group. Its chats outside a project join
 * your own Chats only while "Show factory work with my own" is on.
 */
export function ownListSources(sources: readonly RemoteSource[], isFactory: (machine: string) => boolean, withMine: boolean): RemoteSource[] {
  if (withMine) return [...sources];
  return sources.map((s) => (isFactory(s.machine.id) && s.snapshot ? { ...s, snapshot: { ...s.snapshot, projects: s.snapshot.projects.filter((p) => p.id !== FACTORY_CHATS) } } : s));
}

/**
 * Who is online there, for the group's line: you count while the factory is online (you are reaching
 * it now), even when its list of members is older than your link.
 */
export function factoryPresence(factory: Pick<FactoryView, 'online' | 'members'>, you: string | undefined): { readonly online: number; readonly total: number } {
  const online = factory.members.filter((m) => m.online || (factory.online && m.peerId === you)).length;
  return { online, total: factory.members.length };
}

/** The group's line under its name, and its tooltip. */
export function presenceLine(factory: Pick<FactoryView, 'online' | 'members' | 'name' | 'reconnecting' | 'away'>, you: string | undefined): string {
  // Why it can't be reached, or that your Beluga is linking again (BLG-1677): your actions wait for it.
  if (!factory.online) return awayLine(factory, thisComputer());
  const { online, total } = factoryPresence(factory, you);
  return `${online} of ${total} online`;
}
