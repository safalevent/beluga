import { useEffect, useRef, useState } from 'react';
import { inApp } from './boot.js';
import type { Presence } from './presence.js';

/** How you use the computer now, looked at while something waits for it (the rules: presence.ts). */

/** How often to look, while something waits for it. */
const LOOK_MS = 2_000;
/** Input in the window is looked at right away, at most this often. */
const INPUT_MS = 250;

const INPUT = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focus'] as const;
let lastInput = Date.now();
if (typeof window !== 'undefined') for (const e of INPUT) window.addEventListener(e, () => void (lastInput = Date.now()), { capture: true, passive: true });

async function look(): Promise<Presence> {
  if (inApp()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const { idle, locked } = await invoke<{ readonly idle: number | null; readonly locked: boolean }>('computer_presence');
      return { usedAt: idle === null ? lastInput : Date.now() - idle * 1000, locked };
    } catch {
      // An older app shell: this window's input.
    }
  }
  return { usedAt: lastInput, locked: false };
}

/** Whether `test` holds for how you use the computer now. Looks only while `on`; false otherwise. */
export function usePresence(on: boolean, test: (p: Presence) => boolean): boolean {
  const [yes, setYes] = useState(false);
  const says = useRef(test);
  says.current = test;
  useEffect(() => {
    if (!on) return;
    let off = false;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => void look().then((p) => !off && setYes(says.current(p)));
    const input = (): void => {
      soon ??= setTimeout(() => {
        soon = undefined;
        check();
      }, INPUT_MS);
    };
    check();
    const timer = setInterval(check, LOOK_MS);
    for (const e of INPUT) window.addEventListener(e, input, { capture: true, passive: true });
    return () => {
      off = true;
      clearInterval(timer);
      clearTimeout(soon);
      for (const e of INPUT) window.removeEventListener(e, input, { capture: true });
      setYes(false);
    };
  }, [on]);
  return on && yes;
}
