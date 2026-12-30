import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';
import { type PlaceView, type PlacesView, canRun } from '@beluga/core/sentinel/needs.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Icon } from '../../components/Icon.js';
import { IconButton } from '../../components/ui.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { thisComputer, upFirst } from '../../lib/os-words.js';
import { placeMark } from '../../machines/MachineMark.js';
import { useMachines } from '../../machines/use-machines.js';
import { Pill } from '../inside/AppRow.js';
import { Blocks } from './Blocks.js';
import { CoverTalk } from './CoverTalk.js';
import { usePlaces } from './use-places.js';
import s from './places.module.css';

/** What a place says when all is well: said as what that means for you instead (stateOf). */
const WELL: ReadonlySet<string> = new Set(['On now', 'Off now', 'Ready']);

/** Which place runs them now: the first one that is on and used. */
const runsNow = (places: readonly PlaceView[]): number => places.findIndex((p) => p.on && !p.idle);
const nameOf = (p: PlaceView): string => (p.kind === 'here' ? thisComputer() : p.name);

/** How a place stands, as what it does for your whales. One with something to say for itself says that. */
function stateOf(p: PlaceView, at: number, now: number): string {
  if (p.idle || !WELL.has(p.line)) return p.line;
  if (!p.on) return 'Off now';
  return at === now ? 'Runs them now' : 'Ready to take over';
}

/** The whole list in a sentence or two: where they run, and what happens when that goes off. */
function story(view: Pick<PlacesView, 'whales'>, places: readonly PlaceView[]): string {
  const now = runsNow(places);
  if (now < 0) return 'Nothing in this list is on, so your whales wait.';
  const next = places.slice(now + 1).find((p) => p.on && !p.idle);
  const first = `Your whales run on ${nameOf(places[now]!)}.`;
  if (!next) return `${first} When it’s off, they wait: nothing else is on.`;
  const [can, all] = [next.known ? canRun(view, next) : view.whales.length, view.whales.length];
  return `${first} When it’s off, ${can === all ? `${nameOf(next)} takes over` : can ? `${nameOf(next)} takes over ${can} of them, and the others wait` : `they wait: none can run on ${nameOf(next)} yet`}.`;
}

/**
 * Where my whales run (docs/machines.md), at the end of the Pod page: your computers and factories in
 * order, the first one that is on runs them. It says so in words, and each place says what it does for
 * them. What keeps some from running at a place is a click away, and the order is changed by dragging a
 * row, its arrow keys or its menu. With one place alone there is nothing to say.
 */
export function WhalePlaces() {
  const { view, setOrder } = usePlaces();
  const { home } = useBeluga();
  const machines = useMachines(home);
  const ending = useApp((st) => st.sentinel.cover?.ending);
  const covers = useApp((st) => st.sentinel.cover?.id);
  /** What you just made of it, until the daemon has it. */
  const [mine, setMine] = useState<readonly string[]>();
  const [open, setOpen] = useState<string>();
  const [held, setHeld] = useState<string>();
  const rows = useRef(new Map<string, HTMLLIElement>());
  if (!view || (view.places.length < 2 && !view.more.length)) return null;
  const ids = mine ?? view.places.map((p) => p.id);
  const places = ids.flatMap((id) => view.places.find((p) => p.id === id) ?? []);

  const total = view.whales.length;

  const save = (next: readonly string[]): void => {
    setMine(next);
    void setOrder(next).finally(() => setMine(undefined));
  };
  const to = (list: readonly string[], id: string, at: number): readonly string[] => {
    const rest = list.filter((x) => x !== id);
    return [...rest.slice(0, at), id, ...rest.slice(at)];
  };
  const step = (id: string, by: -1 | 1): void => {
    const at = ids.indexOf(id) + by;
    if (at >= 0 && at < ids.length) save(to(ids, id, at));
  };
  const onKey = (id: string) => (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    step(id, e.key === 'ArrowUp' ? -1 : 1);
  };
  const drag = (id: string) => (e: PointerEvent<HTMLButtonElement>): void => {
    if (e.button !== 0) return;
    // On the window: the row itself moves in the list while it is held.
    e.preventDefault();
    e.currentTarget.focus();
    setHeld(id);
    let now = ids;
    const move = (ev: globalThis.PointerEvent): void => {
      // Its place is after every row whose middle is above the pointer.
      const above = now.filter((x) => x !== id && ((r) => r !== undefined && r.top + r.height / 2 < ev.clientY)(rows.current.get(x)?.getBoundingClientRect())).length;
      const next = to(now, id, above);
      if (next.join() === now.join()) return;
      now = next;
      setMine(next);
    };
    const end = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setHeld(undefined);
      if (now.join() === ids.join()) setMine(undefined);
      else save(now);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const menu = (p: PlaceView, at: number): ActionItem[] => [
    // Nothing is missing for sure: it isn't worth a button.
    ...(p.known && !p.idle && p.blocks.length && canRun(view, p) === total ? [{ label: 'What They May Need…', onSelect: () => setOpen(open === p.id ? undefined : p.id) }] : []),
    { label: 'Move Up', disabled: at === 0, onSelect: () => step(p.id, -1) },
    { label: 'Move Down', disabled: at === places.length - 1, onSelect: () => step(p.id, 1) },
    ...(p.kind === 'factory' ? [{ label: 'Remove', separate: true, hint: `${p.name} runs none of your whales then, except those that live there`, onSelect: () => save(ids.filter((x) => x !== p.id)) }] : []),
  ];
  const add: ActionItem[] = view.more.map((f) => ({ label: f.name, icon: 'factory', ...(f.why ? { disabled: true, hint: f.why } : {}), onSelect: () => save([...ids, f.id]) }));
  const now = runsNow(places);

  return (
    <section className={s.places} aria-label="Where my whales run" data-whale-places={view.auto ? 'auto' : 'set'}>
      <header>
        <h3>Where my whales run</h3>
        <p>{story(view, places)}</p>
      </header>
      <ol>
        {places.map((p, at) => {
          const machine = machines.find((m) => m.id === p.id);
          const shows = p.known && total > 0 && !p.idle;
          const cant = shows ? total - canRun(view, p) : 0;
          return (
            <li key={p.id} ref={(el) => void (el ? rows.current.set(p.id, el) : rows.current.delete(p.id))} data-place={p.name} data-held={held === p.id || undefined}>
              <div className={s.row}>
                <span className={s.mark}>
                  <i>{p.kind === 'factory' ? <Icon name="factory" size={18} /> : p.kind === 'here' ? placeMark(undefined, 18) : machine ? placeMark(machine, 18) : <Icon name="laptop" size={18} />}</i>
                  <button type="button" className={s.grip} aria-label={`Move ${p.name}. Place ${at + 1} of ${places.length}`} title="Drag to change the order" onPointerDown={drag(p.id)} onKeyDown={onKey(p.id)}>
                    <Icon name="rows" size={14} />
                  </button>
                </span>
                <div className={s.words}>
                  <div className={s.name} translate="no">
                    {p.kind === 'here' ? upFirst(thisComputer()) : p.name}
                  </div>
                  <div className={s.line} data-now={at === now || undefined} data-off={!p.on || undefined}>
                    {stateOf(p, at, now)}
                  </div>
                </div>
                {cant ? (
                  <Pill aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? undefined : p.id)}>
                    {open === p.id ? 'Close' : cant === total ? 'None can run here' : `${cant} can’t run here`}
                    {open === p.id ? null : <Icon name="chevronDown" size={10} />}
                  </Pill>
                ) : null}
                <ActionsDropdown items={menu(p, at)}>
                  <IconButton icon="more" label={`More for ${p.name}`} />
                </ActionsDropdown>
              </div>
              {open === p.id && shows ? <Blocks place={p} blocks={p.blocks} /> : null}
              {p.id === covers ? <CoverTalk className={s.talk!} /> : null}
            </li>
          );
        })}
      </ol>
      {ending ? <p className={s.ending}>{ending}.</p> : null}
      {add.length ? (
        <div className={s.foot}>
          <ActionsDropdown items={add} align="start">
            <Pill>
              <Icon name="plus" size={11} />
              Add a Place
            </Pill>
          </ActionsDropdown>
        </div>
      ) : null}
    </section>
  );
}
