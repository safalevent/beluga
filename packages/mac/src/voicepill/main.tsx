// First: zod never probes eval (blocked by the CSP, BLG-672), and Beluga's storage keys become Beluga's before any module reads them.
import '../lib/zod-jitless.js';
import '../lib/storage-rename.js';
import { createRoot } from 'react-dom/client';
import { startI18n } from '../i18n/start.js';
import { inApp } from '../lib/boot.js';
import { apply, followPrefs } from '../lib/prefs.js';
import { VoicePillWindow } from './VoicePillWindow.js';
import '../styles/tokens.css';
import '../styles/base.css';
import '../popup/popup.css';

/** The voice pill's own window, over other apps (see src-tauri/src/voice_pill.rs). */
apply();
// Settings change while it waits, hidden, for the next time.
followPrefs();
if (inApp()) document.documentElement.dataset.app = 'tauri';
document.documentElement.dataset.popup = 'true';

void startI18n().then(() => createRoot(document.getElementById('root')!).render(<VoicePillWindow />));
