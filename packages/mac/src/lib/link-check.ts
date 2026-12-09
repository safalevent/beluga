/**
 * Surface check: a program (.exe, .msi, .app…) clicked in the chat asks first, with Show in its folder
 * or Copy Path, unless you turned it off. Other files and web links open on the click. Off: (its "Don't ask again", or Settings › General). No DOM (tests/link-check.test.ts).
 */
import { revealLabel } from './os-words.js';
import { getPrefs } from './prefs.js';
import { openSheet } from './sheets.js';
import { type KeyPlatform, keyPlatform } from './shortcuts-model.js';

export interface SurfaceCheck {
  /** Only paths ask today; a 'url' would get Copy URL. */
  readonly what: 'path' | 'url';
  /** The path or address, as it's shown and copied. */
  readonly target: string;
  /** What the main button says ("Open", "Open Folder", "Show in File Explorer"). */
  readonly openLabel: string;
  readonly open: () => void;
}

/** Open it, after asking when the check is on. */
export function surfaceCheck(check: SurfaceCheck, on: boolean = getPrefs().linkCheck): void {
  if (on) openSheet({ kind: 'surface_check', ...check });
  else check.open();
}

/** Programs and installers: the viewer has nothing to show of one, and a click in the chat never runs one. */
const PROGRAM = /\.(?:exe|msi|com|scr|lnk|cpl|msc|appref-ms|app|pkg|mpkg|appimage)$/i;

/** A program opens as itself shown in its folder, never run. */
export const showsInFolder = (path: string, dir: boolean): boolean => !dir && PROGRAM.test(path);

export const openLabelOf = (path: string, dir: boolean, os: KeyPlatform = keyPlatform()): string => (dir ? 'Open Folder' : showsInFolder(path, dir) ? revealLabel(undefined, os) : 'Open');
