import { useEffect, useState } from 'react';
import { toastStaysMs } from '@beluga/ui/notice-models.js';
import { Icon } from '../components/Icon.js';
import { IconButton } from '../components/ui.js';
import { useApp, useBeluga } from './beluga.js';
import { brandText } from './brand.js';
import s from './error-line.module.css';

/**
 * Why something didn't work (BLG-1687). BLG-1411 took the toast pop-ups away on purpose; a refusal
 * still has to say why. So the window draws only errors and warnings, as one slim line at its
 * bottom, above Settings and sheets; "Copied", "Saved" and other news stay silent, and so does a
 * reason an open sheet already shows in its own words. Every toast is
 * cleared after its time (a long error stays until it is closed), so screen.toast never goes stale.
 */

const QUIET_MS = 3_500;
/** How long an open sheet gets to show the reason itself before the line does. */
const SHEET_SAYS_MS = 150;

/** The reason without its lead-in ("Something went wrong: ", "Couldn't create the worktree: "): an alert says that part in its title. */
const reasonOf = (text: string): string => text.replace(/^(Something went wrong|Couldn['’]t [^:]{1,60}): /, '').slice(0, 80);

/** Whether an open sheet or alert already says it in its own words (then the line stays quiet). */
const saidInSheet = (text: string): boolean => {
  const reason = reasonOf(text);
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((d) => d.textContent?.includes(reason));
};

export function ErrorLine() {
  const { client } = useBeluga();
  const toast = useApp((st) => st.toast);
  const said = toast && (toast.level === 'error' || toast.level === 'warn') ? toast : undefined;
  // Which said toast was looked at, and whether a sheet already shows it.
  const [looked, setLooked] = useState<{ readonly id: number; readonly inSheet: boolean }>();
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setLooked({ id: said.id, inSheet: saidInSheet(said.text) }), SHEET_SAYS_MS);
    return () => clearTimeout(t);
  }, [said]);
  const shown = said && looked?.id === said.id && !looked.inSheet ? said : undefined;
  // Said by a sheet already: done with it.
  useEffect(() => {
    if (said && looked?.id === said.id && looked.inSheet) client.store.dispatch({ type: 'toast_clear', id: said.id });
  }, [said, looked, client]);
  useEffect(() => {
    if (!toast) return;
    const stays = said ? toastStaysMs(said) : QUIET_MS;
    if (stays === 'until_closed') return;
    const t = setTimeout(() => client.store.dispatch({ type: 'toast_clear', id: toast.id }), stays);
    return () => clearTimeout(t);
  }, [toast, said, client]);
  if (!shown) return null;
  const close = (): void => client.store.dispatch({ type: 'toast_clear', id: shown.id });
  return (
    // Its own pointer handling: a click on it never counts as a click outside an open sheet (which would close it).
    <div className={s.line} role="alert" data-error-line={shown.level} onPointerDown={(e) => e.stopPropagation()}>
      <span className={s.icon} data-level={shown.level}>
        <Icon name="alert" size={13} />
      </span>
      <span className={s.text}>{brandText(shown.text)}</span>
      <IconButton icon="x" label="Close" onClick={close} />
    </div>
  );
}
