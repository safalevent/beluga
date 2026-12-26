import { type MouseEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import type { WidgetTile } from '@beluga/core/sentinel/widgets.js';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { nativeMenus, popUpNative } from '../lib/native-menu.js';
import { useDark } from '../lib/use-dark.js';
import { CreatureFace, coatStyle } from '../sentinel/bot/Creature.js';
import { StillSea } from '../sentinel/board/StillSea.js';
import { ago } from '../tasks/tasks-model.js';
import s from './desktile.module.css';

/**
 * A dashboard's tile as it lies on the desktop (docs/sentinel-bots.md, src-tauri/src/desk_tiles.rs):
 * who fills it, what it is and what it says now. Drag it anywhere, click it for its dashboard;
 * point at it (or right-click) for its size and to take it off. It holds still: nothing on a
 * desktop should keep a computer awake.
 */
export interface Shown {
  readonly tile: WidgetTile | null;
  readonly wide: boolean;
}

const shell = (cmd: string, args?: Record<string, unknown>): void => void import('@tauri-apps/api/core').then(({ invoke }) => invoke(cmd, args)).catch(() => undefined);

/** What it shows, now and each time its sentinel ran. */
function useShown(): Shown | undefined {
  const [shown, setShown] = useState<Shown>();
  useEffect(() => {
    let alive = true;
    let heard = false;
    let off: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<Shown>('desk-tile', (e) => {
          heard = true;
          setShown(e.payload);
        }),
      )
      .then(async (un) => {
        if (!alive) return un();
        off = un;
        const { invoke } = await import('@tauri-apps/api/core');
        const now = await invoke<Shown | null>('desk_tile_state');
        if (alive && !heard && now) setShown(now);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  return shown;
}

/** Moving this far (px) with the button down drags it; less is a click. */
const DRAG_PX = 4;

export function DeskTile() {
  const shown = useShown();
  return shown ? <Card {...shown} /> : null;
}

export function Card({ tile, wide }: Shown) {
  const down = useRef<{ readonly x: number; readonly y: number } | undefined>(undefined);
  const resize = (): void => shell('desk_tile_size', { wide: !wide });
  const remove = (): void => shell('desk_tile_remove');
  const open = (): void => shell('desk_tile_open');
  const press = (e: PointerEvent): void => {
    if (e.button === 0 && !(e.target as HTMLElement).closest('button')) down.current = { x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent): void => {
    if (!down.current || Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) < DRAG_PX) return;
    // The system takes the pointer from here: no pointerup comes.
    down.current = undefined;
    shell('desk_tile_drag');
  };
  const lift = (): void => {
    if (!down.current) return;
    down.current = undefined;
    open();
  };
  const menu = (e: MouseEvent): void => {
    e.preventDefault();
    down.current = undefined;
    if (nativeMenus()) void popUpNative([{ label: 'Open Its Dashboard', onSelect: open }, { label: wide ? 'Make It Small' : 'Make It Wide', onSelect: resize }, { label: 'Take It Off the Desktop', separate: true, onSelect: remove }]);
  };
  return (
    <div className={s.card} data-wide={wide || undefined} data-kind={tile?.kind} onPointerDown={press} onPointerMove={move} onPointerUp={lift} onContextMenu={menu} data-testid="desk-tile">
      {tile ? <Face tile={tile} wide={wide} /> : <p className={s.gone}>This tile is on no dashboard anymore.</p>}
      <div className={s.tools}>
        <button type="button" aria-label={wide ? 'Make It Small' : 'Make It Wide'} onClick={resize}>
          <Icon name="columns" size={11} />
        </button>
        <button type="button" aria-label="Take It Off the Desktop" onClick={remove}>
          <Icon name="x" size={11} />
        </button>
      </div>
    </div>
  );
}

function Face({ tile, wide }: { tile: WidgetTile; wide: boolean }) {
  const dark = useDark();
  // It swims in what the tile shows, in its own colour: you know whose it is from afar.
  const drawn = tile.kind !== 'text' && ((tile.points?.length ?? 0) > 1 || tile.share !== undefined);
  const mood = tile.note === 'paused' ? 'asleep' : 'idle';
  const quiet = tile.note ?? (tile.change ? tile.vs : undefined);
  return (
    <div className={s.face} style={{ '--cell-bg': 'var(--bg-raised)', ...coatStyle(tile.bot?.tint ?? 'steel', dark) } as React.CSSProperties} data-drawn={drawn || undefined}>
      {drawn ? <StillSea points={tile.points ?? []} bot={tile.bars ? undefined : tile.bot} mood={mood} whale={wide ? 58 : 46} top={wide ? 74 : 88} share={tile.share} bars={tile.bars} /> : null}
      <header className={s.head}>
        {tile.bot && !(drawn && !tile.bars) ? <CreatureFace bot={tile.bot} size={26} mood={mood} /> : null}
        <span className={s.title}>{tile.title}</span>
      </header>
      {tile.value ? <div className={s.value} style={{ '--chars': tile.value.length } as React.CSSProperties}>{tile.value}</div> : null}
      {tile.kind === 'text' ? <p className={cx(s.text, Boolean(tile.value) && s.under)}>{tile.text ?? 'Nothing yet: it fills in with its first run.'}</p> : null}
      {tile.kind !== 'text' && (tile.change || quiet) ? (
        <div className={s.change}>
          {tile.change ? <span data-tone={tile.tone}>{wide ? tile.change : tile.change.replace(/ \([^)]*\)$/, '')}</span> : null}
          {quiet && (wide || !drawn || tile.note) ? <span className={s.quiet}>{quiet}</span> : null}
        </div>
      ) : null}
      {tile.kind === 'text' && tile.at ? <Since at={tile.at} /> : null}
    </div>
  );
}

/** How old it is, moving on each minute. */
function Since({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return <span className={s.since}>{ago(at, now)}</span>;
}
