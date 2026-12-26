import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { type Dashboard, type Tile, CHART_TILE_KINDS, GRID_COLUMNS, OUTPUT_SHOWS, type OutputShow, TILE_WIDTHS, type TileHeight, type TileWidth, WIDTH_WORDS, metricOf, outputLook, outputRows, snapWidth, tileCompare, tileMetrics, tileOutput, tileStateIn } from '@beluga/core/sentinel/dashboard-model.js';
import { COMPARE, COMPARE_LABEL, COMPARE_WORDS, type Compare } from '@beluga/core/sentinel/metrics.js';
import { type Sentinel, type SentinelState, lastRunOf } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Args } from '@beluga/ipc/api.js';
import { type CreatureTint, coatOf } from '@beluga/shared/creature.js';
import { Markdown } from '../../chat/Markdown.js';
import { Icon } from '../../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../../components/SpecMenu.js';
import { IconButton, Tip } from '../../components/ui.js';
import { useApi } from '../../lib/beluga.js';
import { inApp } from '../../lib/boot.js';
import { SHOW_TILE } from '../../lib/widget-links.js';
import { ago } from '../../tasks/tasks-model.js';
import { CreatureFace, coatStyle } from '../bot/Creature.js';
import { useDark } from '../../lib/use-dark.js';
import { Days, Goal, Next, Rank, Says, Share, Status } from './Kinds.js';
import { MetricChart, RowsTable, SeriesChart } from '../NumberParts.js';
import { NumberWidget, type Room } from './NumberWidget.js';
import { Sea, SeaBars, Speaks } from './Sea.js';
import w from './widgets.module.css';
import { jsonFence, outputTable, tileCaption, tileNote } from '../numbers-model.js';
import { nearestShape, shapeOf, shapesFor } from '@beluga/core/sentinel/widget-offers.js';
import { goToStep, stepOfTile } from '../step-parts.js';
import { useSentinelActions, useSentinelState } from '../use-sentinel.js';
import { GAP } from './grid.js';
import type { TileSource } from './tile-source.js';
import n from '../numbers.module.css';

const noop = (): void => undefined;
/** A tile nobody in particular fills, on a board with no colour of its own. */
const PLAIN: CreatureTint = 'steel';
/** What is read rather than looked at: a head with its name over it. */
const PLAIN_KINDS: ReadonlySet<Tile['kind']> = new Set(['table', 'output', 'text', 'divider']);
/** Those that are a picture to their edges, with their whale in it: no head over them. A series is one unless it holds several numbers, or was asked for as lines. */
const isPicture = (tile: Tile, state: SentinelState): boolean => {
  if (tile.kind !== 'series') return !PLAIN_KINDS.has(tile.kind);
  const ms = tileMetrics(state, tile);
  return ms.length === 1 && (ms[0]!.kind === 'series' ? (tile.chart ?? 'bar') === 'bar' : tile.chart !== 'bar');
};
const feederId = (t: Tile): string | undefined => t.metric?.sentinelId ?? t.metrics?.[0]?.sentinelId ?? t.sentinelId;
const SHOW_WORDS: Readonly<Record<OutputShow, string>> = { auto: 'As it reads', markdown: 'Markdown', tree: 'A JSON tree', table: 'A table', text: 'Plain text' };

export interface TileCellProps {
  readonly d: Dashboard;
  readonly tile: Tile;
  readonly state: SentinelState;
  readonly source: TileSource | undefined;
  readonly movable: boolean;
  /** Its spot on the grid, 1-based (none: it flows). */
  readonly col?: number | undefined;
  readonly row?: number | undefined;
  /** In the air: its place shows where it would land. */
  readonly lifted: boolean;
  readonly onSize: (id: string, size: TileSize | undefined) => void;
  /** Moved by the arrow keys. */
  readonly onStep: (id: string, dx: number, dy: number) => void;
}
export type TileSize = { readonly w: TileWidth; readonly h: TileHeight };

/**
 * One tile: who fills it (its face, a click opens its chat), its title, what it shows, its menu, and
 * its edges to drag for a size. Drawn again only when something of it changes, never while a tile moves.
 */
export const TileCell = memo(function TileCell({ d, tile, state, source, movable, col, row, lifted, onSize, onStep }: TileCellProps) {
  const feeder = source?.sentinel;
  const picture = isPicture(tile, state);
  // It says that it waits for you in the first of its widgets here, not in all of them.
  const speaks = !feeder || d.tiles.find((t) => feederId(t) === feeder.id && isPicture(t, state))?.id === tile.id;
  // The board's own colour, else that of who fills it: what is drawn in the tile is drawn with it.
  const tint = d.tint ?? (feeder ? botOf(feeder).tint : PLAIN);
  const coat = coatStyle(tint, useDark());
  const place = col !== undefined && row !== undefined ? ({ '--col': col, '--row': row } as React.CSSProperties) : undefined;
  // One that swims in what it draws is there in person already.
  const mark = feeder && !picture ? <Filler sentinel={feeder} where={source.name} state={state} /> : null;
  const api = useApi();
  const a = useSentinelActions();
  const [renaming, setRenaming] = useState(false);
  // Dragging its corner: the size it takes, live, while the pointer moves (it and its neighbours glide).
  const [sizing, setSizing] = useState<{ readonly w: TileWidth; readonly h: TileHeight }>();
  // Let go: the new size holds until the saved board comes back with it (no jump back and forth).
  const [kept, setKept] = useState<{ readonly w: TileWidth; readonly h: TileHeight; readonly was: string }>();
  // The size the board has saved: `tile` already carries a size the grid holds for it (`sized`),
  // and checking against that would flip each render (held, so it isn't saved, so let go, so held…).
  const board = d.tiles.find((x) => x.id === tile.id) ?? tile;
  const saved = `${board.width}:${board.height ?? 1}`;
  const size = sizing ?? (kept && kept.was === saved ? kept : { w: tile.width, h: tile.height ?? 1 });
  // The board makes room for it while its corner is dragged, and until the new size is saved.
  const resizing = sizing ?? (kept && kept.was === saved ? kept : undefined);
  useEffect(() => {
    onSize(tile.id, resizing ? { w: resizing.w, h: resizing.h } : undefined);
  }, [resizing?.w, resizing?.h]);
  // A desktop widget of this tile was clicked: the board scrolls to it and marks it for a moment.
  const [shown, setShown] = useState(false);
  const cellRef = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const on = (e: Event): void => {
      if ((e as CustomEvent<string>).detail !== tile.id) return;
      cellRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setShown(true);
      setTimeout(() => setShown(false), 1600);
    };
    document.addEventListener(SHOW_TILE, on);
    return () => document.removeEventListener(SHOW_TILE, on);
  }, [tile.id]);
  const onRename = (): void => setRenaming(true);
  const cap = tileCaption(state, tile);
  const note = tileNote(cap.state);
  const compare = tileCompare(d, tile);
  const update = (patch: Args<'dashboard.updateTile'>[2]): void => void a.act(() => api.dashboard.updateTile(d.id, tile.id, patch));
  const sentinelId = tile.metric?.sentinelId ?? tile.metrics?.[0]?.sentinelId ?? tile.sentinelId ?? tile.step?.sentinelId;
  // The step it shows, in a pipeline you can change: the way back from a dashboard.
  const feeds = feeder && feeder.from?.edit !== false ? stepOfTile(tile, feeder) : undefined;
  const output = tile.kind === 'output' ? tileOutput(state, tile) : undefined;
  const shapes = shapesFor(tile.kind);
  const now = shapeOf(tile);
  // What few people need, one step further.
  const more_: ActionItem[] = [
    { label: 'Rename…', icon: 'pencil', onSelect: () => onRename?.() },
    ...(tile.kind === 'number' || tile.kind === 'series'
      ? [
          { label: `Compare as the dashboard (${COMPARE_WORDS[d.compare]})`, separate: true, checked: !tile.compare, onSelect: () => update({ compare: null }) },
          ...COMPARE.map((c) => ({ label: `Compare ${COMPARE_WORDS[c]}`, checked: tile.compare === c, onSelect: () => update({ compare: c }) })),
        ]
      : []),
    ...(tile.kind === 'series' ? CHART_TILE_KINDS.map((k, i) => ({ label: k === 'line' ? 'Draw lines' : k === 'area' ? 'Draw areas' : 'Draw bars', ...(i ? {} : { separate: true }), checked: (tile.chart ?? 'line') === k, onSelect: () => update({ chart: k }) })) : []),
    ...(tile.kind === 'output' ? OUTPUT_SHOWS.map((k, i) => ({ label: SHOW_WORDS[k], ...(i ? {} : { separate: true }), checked: (tile.show ?? 'auto') === k, onSelect: () => update({ show: k }) })) : []),
    ...(tile.kind === 'text' ? [{ label: 'Its last headline', separate: true, checked: tile.text !== 'report', onSelect: () => update({ text: 'headline' }) }, { label: 'Its last report', checked: tile.text === 'report', onSelect: () => update({ text: 'report' }) }] : []),
    ...(output?.runId ? [{ label: 'Open the Run', icon: 'arrowRight' as const, separate: true, onSelect: () => a.openRun(output.runId) }] : []),
    ...(feeds && sentinelId ? [{ label: `Open Its Step, “${feeds.name}”`, icon: 'wrench' as const, ...(output?.runId ? {} : { separate: true }), onSelect: () => (goToStep(sentinelId, feeds.id), a.openDetails(sentinelId)) }] : []),
  ];
  const menu: ActionItem[] = [
    ...(tile.kind === 'divider'
      ? [{ label: 'Rename…', icon: 'pencil' as const, onSelect: () => onRename?.() }]
      : [
          ...shapes.map((x) => ({ label: x.label, icon: 'square' as const, checked: now?.id === x.id, onSelect: () => update({ width: x.w, height: x.h }) })),
          // In the app only: a page in a browser has no desktop to put it on.
          ...(inApp() ? [{ label: board.desktop ? 'Take It Off the Desktop' : 'Put It on the Desktop', icon: 'laptop' as const, ...(board.desktop ? {} : { hint: 'A small window that lies there and stays up to date' }), separate: true, onSelect: () => update({ desktop: !board.desktop }) }] : []),
          ...(feeder && cap.state !== 'gone' ? [{ label: `Open ${botOf(feeder).name}`, icon: 'chat' as const, separate: true, onSelect: () => a.open(feeder.id) }] : []),
          { label: 'More', icon: 'more' as const, onSelect: noop, submenu: more_ },
        ]),
    { label: 'Remove', danger: true, separate: true, onSelect: () => void a.act(() => api.dashboard.removeTile(d.id, tile.id)) },
  ];
  /**
   * The corner, dragged: a frame follows the pointer to the pixel, while the tile takes the nearest
   * shape its kind comes in and the others make room. Saved when you let go. Escape puts it back.
   */
  const resize = (e: React.PointerEvent<HTMLElement>): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const cell = e.currentTarget.closest<HTMLElement>('[data-tile]');
    const grid = cell?.parentElement;
    if (!cell || !grid) return;
    const box = cell.getBoundingClientRect();
    const column = (grid.getBoundingClientRect().width + GAP) / GRID_COLUMNS;
    const from: TileSize = { w: tile.width, h: tile.height ?? 1 };
    // One row's worth, as this tile has it now: a chart's row is taller than a number's.
    const line = box.height / from.h;
    let to = from;
    const move = (ev: PointerEvent): void => {
      const width = Math.max(column * 0.7, ev.clientX - box.left);
      const height = Math.max(80, ev.clientY - box.top);
      if (frame.current) Object.assign(frame.current.style, { width: `${width}px`, height: `${height}px` });
      const next = nearestShape(tile.kind, (width + GAP) / column, height / line);
      if (next.w === to.w && next.h === to.h) return;
      to = { w: next.w, h: next.h };
      setSizing(to);
    };
    const stop = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key);
      delete document.documentElement.dataset.dragging;
      setSizing(undefined);
    };
    const up = (): void => {
      stop();
      if (to.w === from.w && to.h === from.h) return;
      setKept({ ...to, was: saved });
      update({ width: to.w, height: to.h });
    };
    const key = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      stop();
    };
    document.documentElement.dataset.dragging = 'resize-xy';
    setSizing(from);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    window.addEventListener('keydown', key);
  };
  const handles = movable ? (
    <>
      <span className={n.resize} data-resize="" onPointerDown={resize} role="separator" aria-label={`Change the shape of ${cap.title || 'this tile'}: drag the corner`} title="Drag to change its shape">
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M9 3.5 3.5 9M9 7 7 9" />
        </svg>
      </span>
      {sizing ? (
        <span ref={frame} className={n.frame} aria-hidden="true">
          <span className={n.sizing}>{shapeOf({ kind: tile.kind, width: sizing.w, height: sizing.h })?.label ?? 'As it was'}</span>
        </span>
      ) : null}
    </>
  ) : null;
  /** The keyboard's way: the arrows with Option move it a cell, with Shift they size it. */
  const onKey = (e: React.KeyboardEvent<HTMLElement>): void => {
    if (!movable || e.target !== e.currentTarget) return;
    const [dx, dy] = e.key === 'ArrowLeft' ? [-1, 0] : e.key === 'ArrowRight' ? [1, 0] : e.key === 'ArrowUp' ? [0, -1] : e.key === 'ArrowDown' ? [0, 1] : [0, 0];
    if (!dx && !dy) return;
    if (e.altKey) onStep(tile.id, dx, dy);
    else if (e.shiftKey && tile.kind !== 'divider') {
      const at = now ? shapes.indexOf(now) : 0;
      const next = shapes[Math.max(0, Math.min(shapes.length - 1, at + (dx || dy)))]!;
      if (next !== now) update({ width: next.w, height: next.h });
    } else return;
    e.preventDefault();
  };
  const own = { 'data-tile': tile.id, 'data-movable': movable ? '' : undefined, 'data-lifted': lifted || undefined, role: 'listitem', tabIndex: movable ? 0 : undefined, onKeyDown: onKey } as const;
  const more = (
    <ActionsDropdown items={menu}>
      <IconButton size="small" icon="more" label={`More for ${cap.title || 'this tile'}`} className={n.cellMore} />
    </ActionsDropdown>
  );
  if (tile.kind === 'divider') {
    return (
      <div {...own} className={n.cell} data-kind="divider" style={place}>
        <div className={n.divider}>
          {renaming ? <TitleInput title={tile.title ?? ''} done={(title) => (setRenaming(false), title !== (tile.title ?? '') && update({ title }))} /> : <span className={n.dividerTitle}>{tile.title || 'Divider'}</span>}
        </div>
        <div className={n.dividerMore}>{more}</div>
      </div>
    );
  }
  // One that is a picture to its edges has no head: its label is where the title is renamed.
  const titleInput = renaming ? <TitleInput title={tile.title ?? cap.title} done={(title) => (setRenaming(false), title !== (tile.title ?? cap.title) && update({ title }))} /> : null;
  const head = (
    <div className={n.cellHead}>
      {titleInput ?? <span className={n.cellTitle}>{cap.title}</span>}
      {mark}
      {note ? <span className={n.note}>{note}</span> : tile.compare && tile.kind !== 'number' ? <span className={n.note}>{COMPARE_WORDS[tile.compare]}</span> : null}
      {more}
    </div>
  );
  return (
    <div ref={cellRef} {...own} className={n.cell} data-shown={shown || undefined} data-kind={tile.kind} data-picture={picture ? '' : undefined} data-w={size.w} data-h={size.h} data-sizing={sizing ? '' : undefined} data-state={cap.state} aria-label={cap.title} style={{ ...place, ...coat }}>
      {picture ? <div className={n.cellCorner}>{more}</div> : head}
      <div className={n.cellBody}>
        <Speaks.Provider value={speaks}>
          <TileBody d={d} tile={{ ...tile, width: size.w, height: size.h }} state={state} compare={compare} note={note} titleInput={picture ? titleInput : null} />
        </Speaks.Provider>
      </div>
      {handles}
    </div>
  );
});

/** A tile as it would be on the board, before it is there: the gallery's previews, laid out at their real size and scaled down. It only shows: nothing in it can be pressed. */
export function WidgetFace({ d, item, tile, width, height, scale }: { d: Dashboard; item: Sentinel; tile: Tile; width: number; height: number; scale: number }) {
  const state = useSentinelState();
  const dark = useDark();
  const cap = tileCaption(state, tile);
  const picture = isPicture(tile, state);
  const face = <CreatureFace bot={botOf(item)} mood={item.paused ? 'asleep' : 'idle'} size={20} />;
  return (
    <div data-widget-face="" className={n.widgetFace} style={{ width, height, transform: `scale(${scale})` }} inert>
      <div className={n.cell} data-kind={tile.kind} data-picture={picture ? '' : undefined} data-w={tile.width} data-h={tile.height ?? 1} data-state={cap.state} style={coatStyle(d.tint ?? botOf(item).tint, dark)}>
        {picture ? null : (
          <div className={n.cellHead}>
            {face}
            <span className={n.cellTitle}>{cap.title}</span>
          </div>
        )}
        <div className={n.cellBody}>
          <TileBody d={d} tile={tile} state={state} compare={tileCompare(d, tile)} note={undefined} />
        </div>
      </div>
    </div>
  );
}

/** Who fills it: its small face; a click opens its chat. */
function Filler({ sentinel, where, state }: { sentinel: Sentinel; where: string; state: SentinelState }) {
  const a = useSentinelActions();
  const me = botOf(sentinel);
  const last = lastRunOf(state, sentinel.id);
  return (
    <Tip label={`${me.name} fills it: ${sentinel.name} · ${where}${last?.endedAt ? ` · ${ago(last.endedAt)}` : ''}`}>
      <button type="button" className={n.filler} data-grab="" aria-label={`Filled by ${me.name}, ${sentinel.name}`} onClick={() => a.open(sentinel.id)}>
        <CreatureFace bot={me} mood={sentinel.paused ? 'asleep' : last?.state === 'failed' ? 'sorry' : 'idle'} size={20} />
      </button>
    </Tip>
  );
}

function TileBody({ d, tile, state, compare, note, titleInput }: { d: Dashboard; tile: Tile; state: SentinelState; compare: Compare; note: string | undefined; titleInput?: React.ReactNode }) {
  const a = useSentinelActions();
  const colors = useTileColors(d, tile, state);
  const sid = tile.metric?.sentinelId ?? tile.metrics?.[0]?.sentinelId;
  const item = state.items.find((x) => x.id === sid);
  const room: Room = tile.height === 2 ? 'large' : tile.width > 1 ? 'wide' : 'small';
  if (tile.kind === 'number') {
    const m = metricOf(state, tile.metric);
    if (!m)
      return (
        <div className={n.waiting}>
          {titleInput ?? <span className={n.cellTitle}>{tileCaption(state, tile).title}</span>}
          <span className={n.quiet}>{note ?? 'gone'}</span>
        </div>
      );
    return <NumberWidget m={m} compare={compare} title={tileCaption(state, tile).title} room={room} item={item} note={note} titleInput={titleInput} onRun={(runId) => a.openRun(runId)} />;
  }
  const tall = tile.height === 2;
  if (tile.kind === 'goal') return <Goal tile={tile} state={state} room={room} item={item} titleInput={titleInput} />;
  if (tile.kind === 'share') return <Share tile={tile} state={state} tint={d.tint} item={item} titleInput={titleInput} />;
  if (tile.kind === 'rank') return <Rank tile={tile} state={state} item={item} titleInput={titleInput} />;
  if (tile.kind === 'days') return <Days tile={tile} state={state} item={item ?? state.items.find((x) => x.id === tile.sentinelId)} titleInput={titleInput} />;
  if (tile.kind === 'status') return <Status tile={tile} state={state} titleInput={titleInput} />;
  if (tile.kind === 'next') return <Next tile={tile} state={state} titleInput={titleInput} />;
  if (tile.kind === 'says') {
    const item = state.items.find((x) => x.id === tile.sentinelId);
    return item ? <Says item={item} state={state} tall={tall} /> : <div className={n.quiet}>gone</div>;
  }
  if (tile.kind === 'series') {
    const ms = tileMetrics(state, tile);
    if (!ms.length) return <div className={n.quiet}>{note ?? 'gone'}</div>;
    const height = (tile.width === 1 ? 140 : 200) + (tall ? 200 : 0);
    // A series metric draws its latest array; numbers draw their points over time.
    if (ms[0]!.kind === 'series') {
      if ((tile.chart ?? 'bar') !== 'bar') return <SeriesChart metric={ms[0]!} kind={tile.chart!} height={height} colors={colors} />;
      return (
        <Titled title={titleInput ?? tileCaption(state, tile).title}>
          <SeaBars values={ms[0]!.series ?? []} unit={ms[0]!.unit} item={item} whale={tall ? 62 : 46} />
        </Titled>
      );
    }
    // One number is its whale's sea; several stay apart as lines.
    if (ms.length === 1 && tile.chart !== 'bar') return <NumberWidget m={ms[0]!} compare={compare} title={tileCaption(state, tile).title} room={tall ? 'large' : 'wide'} detail item={item} note={note} titleInput={titleInput} onRun={(runId) => a.openRun(runId)} />;
    return <MetricChart series={ms} kind={tile.chart ?? 'line'} height={height} colors={colors} onRun={(runId) => a.openRun(runId)} />;
  }
  if (tile.kind === 'table') {
    const m = metricOf(state, tile.metric);
    if (!m?.rows) return <div className={n.quiet}>{note ?? 'gone'}</div>;
    return <RowsTable metric={m} pageSize={tall ? 14 : 6} {...(tile.columns ? { columns: tile.columns } : {})} />;
  }
  if (tile.kind === 'output') return <OutputTile tile={tile} state={state} note={note} />;
  return <TextTile tile={tile} state={state} />;
}

/** The lines of a tile's chart: its own colour first, then others that stay apart from it. */
function useTileColors(d: Dashboard, tile: Tile, state: SentinelState): readonly string[] {
  const dark = useDark();
  const sid = tile.metric?.sentinelId ?? tile.metrics?.[0]?.sentinelId;
  const feeder = state.items.find((x) => x.id === sid);
  const first = d.tint ?? (feeder ? botOf(feeder).tint : PLAIN);
  return useMemo(() => [first, ...LINES.filter((x) => x !== first)].map((x) => coatOf(x, dark).line), [first, dark]);
}
const LINES: readonly CreatureTint[] = ['navy', 'clay', 'moss', 'plum', 'lagoon', 'butter', 'rose', 'steel'];

/** A picture with its name over it. */
const Titled = ({ title, children }: { title: React.ReactNode; children: React.ReactNode }) => (
  <div className={w.number}>
    {children}
    <div className={w.words}>
      <span className={w.label}>{typeof title === 'string' ? <span>{title}</span> : title}</span>
    </div>
  </div>
);

/** A tile's title, renamed in place (empty: its metric's or step's name again). */
function TitleInput({ title, done }: { title: string; done: (title: string) => void }) {
  const [text, setText] = useState(title);
  return (
    <input
      className={n.tileTitleInput}
      value={text}
      aria-label="Tile title"
      autoFocus
      maxLength={80}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => done(text.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done(text.trim());
        if (e.key === 'Escape') done(title);
      }}
    />
  );
}

/**
 * A step's export, always the latest run's: what Claude wrote (the chat's Markdown), a service's
 * answer (the chat's JSON tree, or a table when it's a list), or plain text; with when it came and a
 * link to that run.
 */
function OutputTile({ tile, state, note }: { tile: Tile; state: SentinelState; note: string | undefined }) {
  const a = useSentinelActions();
  const o = tileOutput(state, tile);
  if (!o) return <div className={n.quiet}>{note ?? 'No output yet: it shows after its step runs'}</div>;
  const look = outputLook(o, tile.show);
  let body: React.ReactNode;
  if (look === 'table') {
    let rows: Array<Record<string, unknown>> | undefined;
    try {
      rows = outputRows(JSON.parse(o.text));
    } catch {
      rows = undefined;
    }
    body = rows ? <RowsTable metric={outputTable(rows)} pageSize={tile.height === 2 ? 14 : 6} /> : <pre className={n.outputText}>{o.text}</pre>;
  } else if (look === 'tree') body = <Markdown text={jsonFence(o.text)} />;
  else if (look === 'markdown') body = <Markdown text={o.text} tasks />;
  else body = <pre className={n.outputText}>{o.text}</pre>;
  return (
    <div className={n.output} data-look={look}>
      <div className={n.outputBody}>{body}</div>
      <div className={n.outputFoot}>
        {o.at ? <span>{ago(o.at)}</span> : null}
        {o.cut ? <span>· shortened: the run has all of it</span> : null}
        {o.runId ? (
          <button type="button" className={n.outputRun} onClick={() => a.openRun(o.runId)}>
            Open the run
            <Icon name="arrowRight" size={10} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** A sentinel's last headline, or its last report (the chat's Markdown). */
function TextTile({ tile, state }: { tile: Tile; state: SentinelState }) {
  const api = useApi();
  const last = useMemo(() => [...state.runs].reverse().find((r) => r.sentinelId === tile.sentinelId && r.endedAt), [state.runs, tile.sentinelId]);
  const [report, setReport] = useState<string>();
  useEffect(() => {
    if (tile.text !== 'report' || !last) return;
    let alive = true;
    api.sentinel.runGet(last.id).then(
      (r) => alive && setReport(r.report),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [api, tile.text, last?.id]);
  if (tileStateIn(state, tile) === 'gone') return <div className={n.quiet}>gone</div>;
  if (tileStateIn(state, tile) === 'draft') return <div className={n.quiet}>A draft: it runs once you turn it on</div>;
  if (!last) return <div className={n.quiet}>No runs yet</div>;
  return (
    <div className={n.text}>
      {tile.text === 'report' && report ? <Markdown text={report} tasks /> : <p style={{ margin: 0 }}>{last.headline || 'It ran'}</p>}
      <div style={{ marginTop: 6, fontSize: 11.5, color: 'var(--text-3)' }}>{ago(last.endedAt ?? last.startedAt)}</div>
    </div>
  );
}
