import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { botOf, isNewborn } from '@beluga/core/sentinel/bot.js';
import type { Dashboard, Tile } from '@beluga/core/sentinel/dashboard-model.js';
import { type Sentinel, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { type WidgetOffer, type WidgetShape, offersOf, onBoard } from '@beluga/core/sentinel/widget-offers.js';
import { Icon } from '../../components/Icon.js';
import { IconButton } from '../../components/ui.js';
import { useApi } from '../../lib/beluga.js';
import { Creature, CreatureFace } from '../bot/Creature.js';
import { useSentinelActions, useSentinelState } from '../use-sentinel.js';
import { closeGallery } from './gallery.js';
import { GAP, ROW } from './grid.js';
import { WidgetFace } from './TileCell.js';
import { useWidgetDrag } from './use-widget-drag.js';
import n from '../numbers.module.css';
import s from './gallery.module.css';

/**
 * The widgets, beside the board (docs/sentinel-bots.md): each sentinel with the ones it offers, drawn
 * with its real data in the shapes they come in. Click one and it flies to the board; or drag it to a
 * place. Nothing else is asked. What no sentinel offers is said in words at the end, and your agent
 * makes one that does.
 */
export function WidgetGallery({ d }: { d: Dashboard }) {
  const state = useSentinelState();
  // Who has the most to show comes first.
  const all = useMemo(
    () =>
      state.items
        .filter((x) => !isNewborn(x))
        .map((item) => ({ item, offers: offersOf(state, item) }))
        .filter((x) => x.offers.length)
        .sort((x, y) => y.offers.length - x.offers.length),
    [state.items, state.metrics],
  );
  const [picked, setPicked] = useState<string>();
  const current = all.find((x) => x.item.id === picked) ?? all[0];
  // Escape closes it, unless a widget is in the air (that goes back first).
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as HTMLElement | null)?.closest('input, textarea, [role="menu"]')) closeGallery();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className={s.gallery} data-testid="widget-gallery">
      <header className={s.head}>
        <h2>Widgets</h2>
        <IconButton size="small" icon="x" label="Close Widgets" onClick={closeGallery} />
      </header>
      {current ? (
        <>
          <div className={s.rail} role="tablist" aria-label="Whose widgets">
            {all.map(({ item }) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === current.item.id}
                className={s.who}
                title={`${botOf(item).name}: ${item.name}`}
                onClick={(e) => {
                  setPicked(item.id);
                  e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
                }}
              >
                <CreatureFace bot={botOf(item)} mood={item.paused ? 'asleep' : 'idle'} size={42} />
                <span>{botOf(item).name}</span>
              </button>
            ))}
          </div>
          <div key={current.item.id} className={s.body}>
            <About item={current.item} />
            {current.offers.filter((o) => !o.raw).map((o) => (
              <Offer key={o.id} d={d} offer={o} item={current.item} />
            ))}
            <Raw d={d} offers={current.offers.filter((o) => o.raw)} item={current.item} />
          </div>
        </>
      ) : (
        <p className={s.nothing}>Your whales have nothing to show yet. Say below what you want to see, and one is set up for it.</p>
      )}
      <Ask d={d} />
    </div>
  );
}

/** What a step answered word for word, and whole reports: they live in its chat, and are here for who wants them on a board. */
function Raw({ d, offers, item }: { d: Dashboard; offers: readonly WidgetOffer[]; item: Sentinel }) {
  const [open, setOpen] = useState(false);
  if (!offers.length) return null;
  return (
    <>
      <button type="button" className={s.raw} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} />
        Its raw answers
      </button>
      {open ? offers.map((o) => <Offer key={o.id} d={d} offer={o} item={item} />) : null}
    </>
  );
}

function About({ item }: { item: Sentinel }) {
  const state = useSentinelState();
  return (
    <div className={s.about} data-perk>
      <Creature bot={botOf(item)} mood={item.paused ? 'asleep' : 'idle'} size={84} />
      <div>
        <strong>{botOf(item).name}</strong>
        <span>{item.name}</span>
        <span className={s.when}>{item.paused ? 'Asleep: they fill in once it is on' : `New each time: ${scheduleSentence(item.trigger, (id) => state.items.find((x) => x.id === id)?.name).replace(/^[A-Z]/, (c) => c.toLowerCase())}`}</span>
      </div>
    </div>
  );
}

/** A column's width a preview is laid out at, before it is scaled to the panel: a board's in a usual window. */
const COLUMN = 172;
/** What is read grows with what it holds; the rest is one row of the board, or two. */
const READ: ReadonlySet<Tile['kind']> = new Set(['table', 'output', 'text']);
/** How tall a tile of each kind is on the board, normal and tall. */
const tallOf = (tile: Pick<Tile, 'kind'>, h: 1 | 2): number => (READ.has(tile.kind) ? (h === 1 ? 264 : 440) : h === 1 ? ROW : ROW * 2 + GAP);

function Offer({ d, offer, item }: { d: Dashboard; offer: WidgetOffer; item: Sentinel }) {
  const api = useApi();
  const a = useSentinelActions();
  const [shape, setShape] = useState<WidgetShape>(offer.shapes[0]!);
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(340);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const see = (): void => setRoom(el.clientWidth);
    see();
    const o = new ResizeObserver(see);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const tile: Omit<Tile, 'id'> = { ...offer.content, width: shape.w, ...(shape.h === 2 ? { height: 2 as const } : {}) };
  const real = { w: shape.w * COLUMN + (shape.w - 1) * GAP, h: tallOf(offer.content, shape.h) };
  const scale = Math.min(1, room / real.w, 264 / real.h);
  const take = useWidgetDrag({
    dashboardId: d.id,
    tile: () => tile,
    size: () => real,
    ghostClass: n.ghost!,
    add: async (spot) => Boolean(await a.act(() => api.dashboard.addTile(d.id, { ...tile, ...(spot ? { col: spot.col, row: spot.row } : {}) } as Parameters<typeof api.dashboard.addTile>[1]))),
  });
  const has = onBoard(d.tiles, offer.content);
  return (
    <div className={s.offer} data-offer={offer.id}>
      <div ref={box} className={s.stage}>
        <div
          role="button"
          tabIndex={0}
          className={s.frame}
          aria-label={`Add ${offer.label}, ${shape.label.toLowerCase()}`}
          style={{ width: real.w * scale, height: real.h * scale }}
          onPointerDown={take}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            void a.act(() => api.dashboard.addTile(d.id, tile as Parameters<typeof api.dashboard.addTile>[1]));
          }}
        >
          <WidgetFace d={d} item={item} tile={{ ...tile, id: `offer-${offer.id}` }} width={real.w} height={real.h} scale={scale} />
          <span className={s.plus} aria-hidden="true">
            <Icon name="plus" size={13} />
          </span>
        </div>
      </div>
      <div className={s.foot}>
        <span className={s.label}>{offer.label}</span>
        {has ? <span className={s.has}>On this board</span> : null}
        <div className={s.shapes} role="radiogroup" aria-label={`Shape of ${offer.label}`}>
          {offer.shapes.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={x.id === shape.id} aria-label={x.label} title={x.label} className={s.shape} onClick={() => setShape(x)}>
              <span style={{ width: 5 + x.w * 3.4, height: x.h === 2 ? 15 : 8 }} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** What nobody offers yet: say it, and your agent sets up who brings it. */
function Ask({ d }: { d: Dashboard }) {
  const api = useApi();
  const a = useSentinelActions();
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const send = (): void => {
    const said = words.trim();
    if (!said || busy) return;
    setBusy(true);
    void a
      .act(() => api.dashboard.ask(d.id, said))
      .then((went) => went && (setWords(''), closeGallery()))
      .finally(() => setBusy(false));
  };
  return (
    <footer className={s.ask}>
      <textarea
        value={words}
        rows={1}
        placeholder="Something else? Say what you want to see…"
        aria-label="What should it show?"
        onChange={(e) => setWords(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      {words.trim() ? (
        <IconButton size="small" icon="send" label="Ask for It" disabled={busy} onClick={send} />
      ) : (
        <button type="button" className={s.heading} onClick={() => void a.act(() => api.dashboard.addTile(d.id, { kind: 'divider', title: 'New section' }))}>
          Add a heading
        </button>
      )}
    </footer>
  );
}

