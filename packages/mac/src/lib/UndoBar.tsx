import { useEffect } from 'react';
import { Icon } from '../components/Icon.js';
import { useBeluga } from './beluga.js';
import { followArchives } from './undo-away.js';
import { noteTyping, undoKey, undoNow, useUndoable } from './undo.js';
import s from './UndoBar.module.css';

/**
 * The Undo bar: for a few seconds after you settle a chat, put it off till later or archive it,
 * what you did and Undo (⌘Z does the same). A new one replaces the last. The archive's comes
 * from the daemon (its toast carries the undo), so every way to archive offers it.
 */
export function UndoBar() {
  const shown = useUndoable();
  useUndoKeys();
  useArchiveUndo();
  if (!shown?.bar) return null;
  return (
    <div className={s.wrap} role="status" aria-live="polite">
      <div key={shown.id} className={s.toast} data-undo-bar="">
        <Icon name="check" size={13} className={s.icon} />
        <span className={s.text}>{shown.text}</span>
        <button type="button" className={s.undo} onClick={undoNow}>
          Undo
        </button>
      </div>
    </div>
  );
}

function useUndoKeys(): void {
  useEffect(() => {
    window.addEventListener('keydown', undoKey);
    window.addEventListener('input', noteTyping, true);
    return () => {
      window.removeEventListener('keydown', undoKey);
      window.removeEventListener('input', noteTyping, true);
    };
  }, []);
}

/** An archive you asked for in this window (another computer's: machines/pane-clients.ts). */
function useArchiveUndo(): void {
  const { client } = useBeluga();
  useEffect(() => followArchives(client), [client]);
}
