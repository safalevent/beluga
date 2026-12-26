import { type ButtonHTMLAttributes, forwardRef, useEffect, useRef, useState } from 'react';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { BELUGA } from '../components/beluga-path.js';
import { IconButton, Tip } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { APP_MENU, type AppMenuRow, WINDOWS_MENU, appearanceOf } from '../lib/app-menu-model.js';
import { inApp, windowsApp } from '../lib/boot.js';
import { useBeluga } from '../lib/beluga.js';
import { commandState } from '../lib/commands.js';
import { isCommand, runMenuItem, runWindowsMenuItem } from '../lib/native.js';
import { usePrefs } from '../lib/prefs.js';
import { chordLabel } from '../lib/shortcuts-model.js';
import { useShortcutKeys } from '../lib/shortcuts.js';
import s from './AppMenu.module.css';

/** Whether the window shows the menu button: a browser has no menu bar, and Windows keeps its own hidden. */
export const hasAppMenuButton = (): boolean => !inApp() || windowsApp();

/**
 * The menu bar in a browser (lib/app-menu-model.ts): one button where the Mac's traffic lights
 * would be, Settings first. On Windows the app shows the beluga with three dots there instead of a
 * menu bar across the window: it opens the whole menu bar as one menu, drawn as macOS draws its
 * menus. On a Mac and on Linux the app has its menu bar, so there it shows nothing.
 */
export function AppMenu() {
  if (windowsApp()) return <WindowsMenu />;
  return inApp() ? null : <BrowserMenu />;
}

function BrowserMenu() {
  const { client, ui } = useBeluga();
  const actions = useActions();
  const toItem = useToItem((id) => runMenuItem(id, client, ui, actions));
  return (
    <ActionsDropdown items={APP_MENU.map(toItem)} align="start">
      <IconButton size="large" icon="gear" label="Settings and menus" />
    </ActionsDropdown>
  );
}

function WindowsMenu() {
  const { client, ui } = useBeluga();
  const actions = useActions();
  const [open, setOpen] = useState(false);
  const giveBack = useRef<(() => void) | undefined>(undefined);
  // A menu bar never takes the focus, and this menu does: it goes back before a row runs (Paste
  // needs its field) and when the menu closes. Once, so what a row focuses keeps it.
  const restoreFocus = (): void => {
    const back = giveBack.current;
    giveBack.current = undefined;
    back?.();
  };
  const change = (next: boolean): void => {
    if (next) giveBack.current = focusKeeper();
    else restoreFocus();
    setOpen(next);
  };
  const toItem = useToItem((id) => {
    restoreFocus();
    runWindowsMenuItem(id, client, ui, actions);
  });
  // F10 opens the menu, as it opens a menu bar elsewhere on Windows.
  const toggle = useRef(() => {});
  toggle.current = () => change(!open);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'F10' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      toggle.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // What each row can do right now, read as the menu opens.
  const state = client.store.getState();
  const withState = (r: AppMenuRow): ActionItem => {
    const item = toItem(r);
    if (r.submenu) return { ...item, submenu: r.submenu.map(withState) };
    if (!r.id || !isCommand(r.id)) return item;
    const st = commandState(state, r.id);
    return { ...item, disabled: !st.enabled, ...(st.checked !== undefined ? { checked: st.checked } : {}), ...(st.label ? { label: st.label } : {}) };
  };
  return (
    <ActionsDropdown items={open ? WINDOWS_MENU.map(withState) : []} align="start" open={open} onOpenChange={change} macos>
      <BelugaButton />
    </ActionsDropdown>
  );
}

/** Menu rows as the dropdown takes them, with your keys and the appearance you picked. */
function useToItem(run: (id: string) => void): (r: AppMenuRow) => ActionItem {
  const keysOf = useShortcutKeys();
  const { appearance } = usePrefs();
  const toItem = (r: AppMenuRow): ActionItem => {
    const picks = appearanceOf(r.id);
    const keys = r.keys ? chordLabel(r.keys) : r.id ? keysOf(r.id) : undefined;
    return {
      label: r.label,
      ...(r.separate ? { separate: true } : {}),
      ...(r.icon ? { icon: r.icon } : {}),
      ...(keys ? { keys } : {}),
      ...(picks ? { checked: picks === appearance } : {}),
      ...(r.submenu ? { submenu: r.submenu.map(toItem) } : {}),
      onSelect: () => (r.id ? run(r.id) : undefined),
    };
  };
  return toItem;
}

/** Gives the focus back to what has it now, with what's selected in it (a text field keeps its own). */
function focusKeeper(): () => void {
  const el = document.activeElement;
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
  return () => {
    if (el instanceof HTMLElement && el.isConnected) el.focus({ preventScroll: true });
    if (!range || el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return;
    const now = document.getSelection();
    now?.removeAllRanges();
    now?.addRange(range);
  };
}

/** The button passes on what the dropdown gives it (its press, its ref), as IconButton does. */
const BelugaButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function BelugaButton(props, ref) {
  return (
    <Tip label="Menu">
      <button ref={ref} type="button" className={s.button} aria-label="Menu" {...props}>
        <svg width="22" height="18" viewBox="56 147 912 730" aria-hidden="true">
          <path d={BELUGA} fill="currentColor" fillRule="evenodd" />
        </svg>
        <svg width="4" height="14" viewBox="0 0 4 14" aria-hidden="true" fill="currentColor">
          <circle cx="2" cy="2" r="1.4" />
          <circle cx="2" cy="7" r="1.4" />
          <circle cx="2" cy="12" r="1.4" />
        </svg>
      </button>
    </Tip>
  );
});
