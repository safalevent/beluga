import { useCallback, useRef, useState } from 'react';
import type { PillLevel } from '@beluga/shared/voice-pill.js';
import type { DictationState } from '../lib/dictation.js';
import type { Followed } from '../lib/dictation-away.js';

/** Enough of the levels for the bars' ripple. */
const KEPT = 40;

/** A dictation another part of Beluga listens to, as it says it (lib/dictation-away.ts), for the pill to draw. */
export function useFollowed(): { readonly state: DictationState | undefined; readonly levels: () => readonly PillLevel[]; readonly hear: (f: Followed) => void } {
  const [state, setState] = useState<DictationState | undefined>();
  const wave = useRef<readonly PillLevel[]>([]);
  const last = useRef('');
  const levels = useCallback(() => wave.current, []);
  const hear = useCallback((f: Followed): void => {
    const now = performance.now();
    wave.current = f.state ? [...wave.current, ...f.wave.map((w) => ({ level: w.level, at: now - w.ago }))].slice(-KEPT) : [];
    // Told many times a second, mostly for the levels: drawn again only when the words change.
    const said = JSON.stringify(f.state ?? null);
    if (said === last.current) return;
    last.current = said;
    setState(f.state);
  }, []);
  return { state, levels, hear };
}
