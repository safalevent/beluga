// First: zod never probes eval (blocked by the CSP, BLG-672), and Beluga's storage keys become Beluga's before any module reads them.
import '../lib/zod-jitless.js';
import '../lib/storage-rename.js';
import { createRoot } from 'react-dom/client';
import { startI18n } from '../i18n/start.js';
import { inApp } from '../lib/boot.js';
import { apply, followPrefs } from '../lib/prefs.js';
import { DeskTile } from './DeskTile.js';
import '../styles/tokens.css';
import '../styles/base.css';
import '../popup/popup.css';

/** A dashboard's tile on the desktop, in its own window (see src-tauri/src/desk_tiles.rs). It stays for days: a theme picked meanwhile is its too. */
apply();
followPrefs();
if (inApp()) document.documentElement.dataset.app = 'tauri';
document.documentElement.dataset.popup = 'true';

void startI18n().then(() => createRoot(document.getElementById('root')!).render(<DeskTile />));
