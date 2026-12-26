import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { Dashboard } from '@beluga/core/sentinel/dashboard-model.js';
import type { SentinelState } from '@beluga/core/sentinel/model.js';
import { IconButton } from '../../components/ui.js';
import { inApp } from '../../lib/boot.js';
import { useClock } from '../../lib/window-active.js';
import { useDark } from '../../lib/use-dark.js';
import { coatStyle } from '../bot/Creature.js';
import { FedBy } from '../FedBy.js';
import { BoardGrid } from './BoardGrid.js';
import s from './wall.module.css';

/** The whole screen for one dashboard, to leave open: its tiles larger, the time, and nothing else. Escape, or ×, and you are back. */
export function Wall({ d, state, close }: { d: Dashboard; state: SentinelState; close: () => void }) {
  const now = useClock(true, 15_000);
  const dark = useDark();
  useEffect(() => {
    const window_ = inApp() ? import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow()) : undefined;
    // It may be full screen already: then it stays so after.
    const was = window_?.then(async (w) => {
      const full = await w.isFullscreen();
      if (!full) await w.setFullscreen(true);
      return full;
    });
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      void was?.then(async (full) => {
        if (!full) await (await window_)?.setFullscreen(false);
      }).catch(() => undefined);
    };
  }, []);
  return createPortal(
    <div className={s.wall} role="dialog" aria-modal="true" aria-label={`${d.name}, full screen`} style={coatStyle(d.tint ?? 'steel', dark)}>
      <header className={s.head}>
        <h1>{d.name}</h1>
        <FedBy d={d} state={state} now={now} />
        <span className={s.grow} />
        <time>{new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
        <IconButton icon="x" label="Leave Full Screen" onClick={close} />
      </header>
      <div className={s.board}>
        <BoardGrid d={d} state={state} still />
      </div>
    </div>,
    document.body,
  );
}
