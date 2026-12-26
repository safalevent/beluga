import { useSyncExternalStore } from 'react';

/** Whether the window is dark now (themes.ts sets `data-theme`): for what is drawn in its own colours, not the tokens'. */
const listeners = new Set<() => void>();
let watch: MutationObserver | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!watch) {
    watch = new MutationObserver(() => listeners.forEach((l) => l()));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    watch?.disconnect();
    watch = undefined;
  };
}

export const useDark = (): boolean => useSyncExternalStore(subscribe, () => document.documentElement.dataset.theme === 'dark');
