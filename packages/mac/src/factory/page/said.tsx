import { useEffect, useSyncExternalStore } from 'react';
import { Icon } from '../../components/Icon.js';
import { IconButton } from '../../components/ui.js';
import p from './page.module.css';

/**
 * What a factory last answered to something you did in its Settings (BLG-1672): "Removed
 * llama3:8b.", or why it refused. The app draws no toasts since BLG-1411, so the pane and the
 * sheets that stay open say it in a line of their own. A refusal stays until closed or the next
 * answer; the rest goes after a few seconds.
 */

export interface FactorySaid {
  readonly id: number;
  readonly factory: string;
  readonly text: string;
  readonly level: 'success' | 'error';
}

const SUCCESS_STAYS_MS = 6_000;

let said: FactorySaid | undefined;
let seq = 0;
const listeners = new Set<() => void>();
const emit = (): void => {
  for (const l of [...listeners]) l();
};

/** Say what `factory` answered. */
export function sayFactory(factory: string, text: string, level: FactorySaid['level']): void {
  said = { id: ++seq, factory, text, level };
  emit();
}

/** Take back what was said (closed, or its time is up). */
export function clearFactorySaid(id: number): void {
  if (said?.id !== id) return;
  said = undefined;
  emit();
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function useFactorySaid(factory: string): FactorySaid | undefined {
  const now = useSyncExternalStore(subscribe, () => said);
  return now?.factory === factory ? now : undefined;
}

/** The line itself: an icon, the words, and a close button. Nothing when nothing was said. */
export function FactorySaidLine({ factory }: { readonly factory: string }) {
  const now = useFactorySaid(factory);
  useEffect(() => {
    if (!now || now.level !== 'success') return;
    const t = setTimeout(() => clearFactorySaid(now.id), SUCCESS_STAYS_MS);
    return () => clearTimeout(t);
  }, [now]);
  if (!now) return null;
  const error = now.level === 'error';
  return (
    <div className={p.said} role={error ? 'alert' : 'status'} data-factory-said={now.level}>
      <Icon name={error ? 'alert' : 'check'} size={13} />
      <span className={p.grow}>{now.text}</span>
      <IconButton icon="x" label="Close" onClick={() => clearFactorySaid(now.id)} />
    </div>
  );
}
