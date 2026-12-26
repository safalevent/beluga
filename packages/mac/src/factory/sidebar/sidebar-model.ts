// Relative, not @beluga: the root's tests and typecheck read this file too.
import { type Access, type FactoryItem, type FactoryView, sortedForYou } from '../../../../../src/shared/factory.js';
import { takesAway } from '../../../../../src/shared/factory-later.js';
import { keptLine } from '../page/page-model.js';
import { KEPT_ASKED } from '../../../../../src/workspaces/put-away.js';
import { IDLE_SIGNAL } from '../../layout/attention-model.js';
import type { RemoteProject, RemoteSource, RemoteWorkspace } from '../../machines/remote-work.js';

/**
 * A factory's work in the sidebar with your own (BLG-1587), as plain data. Every row of the sidebar
 * has a place (This Mac, one of your computers, a factory) and a person (you, or a member of a
 * factory). The filter beside search narrows by whose, place and person, and Group By regroups the
 * same rows under the sidebar's section headers. No DOM here (tests/factory-sidebar-model.test.ts).
 */

/** This Mac, as a place. */
export const HERE = 'here';
/** You, as a person. */
export const ME = 'me';

export const GROUP_BYS = ['none', 'place', 'person'] as const;
export type GroupBy = (typeof GROUP_BYS)[number];

export interface PlaceFilter {
  /** Mine (the default) or everyone's on the factories you're in. */
  readonly whose: 'mine' | 'everyone';
  /** One place only: HERE, a computer's id or a factory's id. */
  readonly place?: string;
  /** One person only: ME or a member's peer id. Picking one shows theirs even while Whose is Mine. */
  readonly person?: string;
  readonly group: GroupBy;
}

export const MINE_ONLY: PlaceFilter = { whose: 'mine', group: 'none' };

/** What the filter reads of a row. */
export interface Placed {
  readonly place: string;
  readonly person: string;
  /** Another member's, sorted in your own lists too: they let you in. */
  readonly letIn?: true;
}

/** Whether a row shows under the filter. */
export function placeShows(filter: PlaceFilter, row: Placed): boolean {
  if (filter.place && row.place !== filter.place) return false;
  if (filter.person) return row.person === filter.person;
  return filter.whose === 'everyone' || row.person === ME;
}

/** The same for the categories (Inbox, Working, Later, Settled): Mine has what you were let in to too. */
export const inboxShows = (filter: PlaceFilter, row: Placed): boolean => placeShows(filter, row) || (row.letIn === true && !filter.person && placeShows({ ...filter, whose: 'everyone' }, row));

/** Whether the filter is changed from the default (the button shows it). */
export const placeFilterOn = (filter: PlaceFilter): boolean => filter.whose !== 'mine' || !!filter.place || !!filter.person || filter.group !== 'none';

/** Whether This Mac's own rows (always yours, always here) show under the filter. */
export const hereShows = (filter: PlaceFilter): boolean => placeShows(filter, { place: HERE, person: ME });

/** A place or a person, as the filter menu and the group headers name it. */
export interface Named {
  readonly id: string;
  readonly label: string;
}

export interface RowGroup<T> {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly T[];
}

/**
 * The rows that show, grouped as the filter says: one group with every row (Group By nothing), else
 * one per place or person in the order given (This Mac or you first), an empty one left out.
 */
export function groupRows<T extends Placed>(rows: readonly T[], filter: PlaceFilter, names: { readonly places: readonly Named[]; readonly people: readonly Named[] }): Array<RowGroup<T>> {
  const shown = rows.filter((r) => placeShows(filter, r));
  if (filter.group === 'none') return shown.length ? [{ key: 'all', label: '', rows: shown }] : [];
  const field: keyof Placed = filter.group;
  const order = filter.group === 'place' ? names.places : names.people;
  const known = new Set(order.map((n) => n.id));
  const others = [...new Set(shown.map((r) => r[field]).filter((id) => !known.has(id)))].map((id) => ({ id, label: id }));
  return [...order, ...others].map((n) => ({ key: n.id, label: n.label, rows: shown.filter((r) => r[field] === n.id) })).filter((g) => g.rows.length);
}

// ---- a factory's chats and worktrees, as a computer's

/** What a factory's row carries beyond a computer's: whose it is and who may work on it. */
export interface FactoryMark extends Placed {
  readonly factory: string;
  readonly factoryName: string;
  /** The owner's name ("Mia"); yours: "You". */
  readonly owner: string;
  readonly ownerId?: string;
  readonly access: Access;
  /** Kept on the factory (BLG-1669), in words: "Kept on lucebox: it has commits not pushed". */
  readonly kept?: string;
  /** Someone chose Keep on it: Stop Keeping takes it back. */
  readonly keptAsked?: true;
}

const CHATS = 'chats';
const NO_IDS: ReadonlySet<string> = new Set();
/** The name a computer gives its chats outside a project (src/workspaces/manager.ts): an older factory sends it as the project. */
const CHATS_NAME = 'Chats';

/**
 * Where a factory's item goes: under Chats when it's a chat outside a project there (its screen says so,
 * or the factory names no project, or names its own Chats), else under its project by name.
 */
function projectOf(it: Pick<FactoryItem, 'item' | 'project'>, chatsThere: ReadonlySet<string>): string {
  if (chatsThere.has(it.item.id) || !it.project) return CHATS;
  return it.item.kind === 'chat' && it.project === CHATS_NAME ? CHATS : it.project;
}

/** Your peer id there: what the factory says, else none (every row is someone else's then). */
const personOf = (owner: string, you: string | undefined): string => (owner === you ? ME : owner);

const nameOf = (factory: Pick<FactoryView, 'members'>, peer: string): string => factory.members.find((m) => m.peerId === peer)?.name ?? 'A member';

/**
 * A factory's chats and worktrees as its computer's work (the factory is that computer): the factory's
 * own list, each with its owner and access, plus chats you started there that its list doesn't have
 * yet (yours). What the computer's screen says of a row (waiting on you, its git dot) is kept.
 * What a sentinel had made there (`ofSentinels`, or what its screen says) is on the sentinel's page, not here, unless it needs you.
 * What you did there while it was away shows as done (`later`), whatever its own screen last said.
 * Projects are by name; a computer's own projects list gives their origins (remote-work.ts withOrigin).
 */
export function factorySource(src: RemoteSource, factory: Pick<FactoryView, 'id' | 'name' | 'items' | 'members'> & Partial<Pick<FactoryView, 'you' | 'later'>>, you: string | undefined, ofSentinels: ReadonlySet<string> = NO_IDS): { readonly source: RemoteSource; readonly marks: ReadonlyMap<string, FactoryMark> } {
  const there = withSorted((src.snapshot?.projects ?? []).flatMap((p) => p.workspaces), factory.later ?? []);
  const gone = goneWith([...there.values()], factory.later ?? []);
  const chatsThere = new Set((src.snapshot?.projects ?? []).filter((p) => p.id === CHATS).flatMap((p) => p.workspaces.map((w) => w.id)));
  const said = new Set(src.snapshot?.ofSentinels);
  const hidden = (id: string): boolean => gone.has(id) || said.has(id) || (ofSentinels.has(id) && there.get(id)?.signal?.level !== 'needs');
  const marks = new Map<string, FactoryMark>();
  const byProject = new Map<string, RemoteWorkspace[]>();
  const add = (project: string, w: RemoteWorkspace): void => void byProject.set(project, [...(byProject.get(project) ?? []), w]);
  const mark = (person: string, owner: string, ownerId: string | undefined, access: Access): FactoryMark => ({ place: factory.id, person, factory: factory.id, factoryName: factory.name, owner, ...(ownerId ? { ownerId } : {}), access });
  for (const it of factory.items) {
    if (it.item.kind !== 'chat' && it.item.kind !== 'worktree') continue;
    if (hidden(it.item.id) || (it.chat && hidden(it.chat))) continue;
    const seen = there.get(it.item.id);
    const working = it.running && !seen?.signal ? { signal: { ...IDLE_SIGNAL, working: true, tip: 'Working' } } : {};
    // An older factory names no chat: its own screen may.
    const chat = it.chat ?? seen?.chat;
    const under = chat ?? seen?.under;
    add(projectOf(it, chatsThere), { id: it.item.id, name: it.title, kind: it.item.kind, ...(seen?.signal ? { signal: seen.signal } : {}), ...(seen?.git ? { git: seen.git } : {}), ...(chat ? { chat } : {}), ...(under ? { under } : {}), ...(seen?.place ? { place: seen.place } : {}), ...(seen?.line ? { line: seen.line } : {}), ...working });
    const person = personOf(it.owned.owner, you);
    const letIn = factory.you && sortedForYou({ you: factory.you }, it.owned) ? { letIn: true as const } : {};
    const m = { ...mark(person, person === ME ? 'You' : nameOf(factory, it.owned.owner), it.owned.owner, it.owned.access), ...letIn };
    marks.set(it.item.id, it.kept ? { ...m, kept: keptLine(factory.name, it.kept.why), ...(it.kept.why === KEPT_ASKED ? { keptAsked: true as const } : {}) } : m);
  }
  for (const p of src.snapshot?.projects ?? []) {
    for (const { id } of p.workspaces) {
      const w = there.get(id)!;
      if (w.kind !== 'chat' || marks.has(w.id) || hidden(w.id)) continue;
      add(p.id === CHATS ? CHATS : p.name, w);
      marks.set(w.id, mark(ME, 'You', you, 'open'));
    }
  }
  const projects: RemoteProject[] = [...byProject].map(([name, workspaces]) => ({ id: name === CHATS ? CHATS : `factory:${name}`, name, workspaces }));
  const snapshot = { projects, plans: [], sentinels: [], tasks: [], dashboards: [] };
  return { source: { ...src, snapshot }, marks };
}

type Later = NonNullable<FactoryView['later']>;

/** Its rows by id, each in the category you put it in while the factory was away. */
function withSorted(rows: readonly RemoteWorkspace[], later: Later): Map<string, RemoteWorkspace> {
  const put = new Map(later.flatMap((l) => (takesAway(l.change) ? [] : [[l.id, l.change === 'settle' ? 'settled' : 'active'] as const])));
  return new Map(
    rows.map((w) => {
      const category = put.get(w.id);
      return [w.id, category ? { ...w, place: { handRaised: false, sortAt: 0, ...w.place, category } } : w];
    }),
  );
}

/** What you archived or deleted while it was away, with everything under it. */
function goneWith(rows: readonly RemoteWorkspace[], later: Later): ReadonlySet<string> {
  const gone = new Set(later.filter((l) => takesAway(l.change)).map((l) => l.id));
  for (let size = -1; gone.size && size !== gone.size; ) {
    size = gone.size;
    for (const w of rows) if ((w.chat && gone.has(w.chat)) || (w.under && gone.has(w.under))) gone.add(w.id);
  }
  return gone;
}

/** A factory's plans or sentinels for Work and Sentinel, each with its marks. */
export function factoryListItems(factory: Pick<FactoryView, 'id' | 'name' | 'items' | 'members'>, kind: 'plan' | 'sentinel', you: string | undefined): Array<{ readonly id: string; readonly title: string; readonly project?: string; readonly mark: FactoryMark }> {
  return factory.items
    .filter((it) => it.item.kind === kind)
    .map((it) => {
      const person = personOf(it.owned.owner, you);
      return {
        id: it.item.id,
        title: it.title,
        ...(it.project ? { project: it.project } : {}),
        mark: { place: factory.id, person, factory: factory.id, factoryName: factory.name, owner: person === ME ? 'You' : nameOf(factory, it.owned.owner), ownerId: it.owned.owner, access: it.owned.access },
      };
    });
}

/** The people a filter can pick: you, then each factory's other members once, by name. */
export function peopleOf<F extends Pick<FactoryView, 'members'>>(factories: readonly F[], you: (f: F) => string | undefined): Named[] {
  const seen = new Map<string, string>();
  for (const f of factories) for (const m of f.members) if (m.peerId !== you(f) && !seen.has(m.peerId)) seen.set(m.peerId, m.name);
  return [{ id: ME, label: 'You' }, ...[...seen].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label))];
}

/** A row's access as one icon's tooltip: only to see, or private; one people can edit says nothing. */
export function accessTip(mark: Pick<FactoryMark, 'access' | 'owner'>): string | undefined {
  if (mark.access === 'claimed') return mark.owner === 'You' ? 'People can see it; only you, and whom you let in, edit it' : `You can see it; ${mark.owner} edits it. Knock to ask`;
  if (mark.access === 'private') return mark.owner === 'You' ? 'Private: only you and whom you let in see it' : `Private to ${mark.owner}: you were let in`;
  return undefined;
}

/**
 * A factory row's accessible name (BLG-1680): what it is, whose, where it runs, and under which of
 * your projects when it's the copy there ("add-auth, Theo’s, on build-box, in bob-api"). The row in
 * the factory's own group says no project, so the two copies of one item never share a name.
 */
export const factoryRowName = (name: string, mark: Pick<FactoryMark, 'owner' | 'factoryName'>, inProject?: string): string =>
  `${name}, ${mark.owner === 'You' ? 'yours' : `${mark.owner}’s`}, on ${mark.factoryName}${inProject ? `, in ${inProject}` : ''}`;
