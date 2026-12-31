import type { SocketClient } from '@beluga/ipc/socket-client.js';

/**
 * The ways back when a plugin breaks the window (docs/plugins.md, "When something breaks"):
 *  - a window opened with `?safe` loads none of them (Help › Reload Without Plugins, which the app's own menu does);
 *  - a mod that was starting when the window died is turned off the next time, by itself.
 */

const STARTING = 'beluga.mods.starting';
/** A window that still answers this long after a mod started came through it. */
const ALIVE_MS = 4000;

export const safeWindow = (): boolean => new URLSearchParams(location.search).has('safe');

/** Load the window again with no plugin in it, or with them (`false`). */
export function reloadWindow(safe: boolean): void {
  const url = new URL(location.href);
  if (safe) url.searchParams.set('safe', '1');
  else url.searchParams.delete('safe');
  location.replace(url);
}

const read = (): readonly string[] => {
  try {
    const kept = JSON.parse(localStorage.getItem(STARTING) ?? '[]') as unknown;
    return Array.isArray(kept) ? kept.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const write = (ids: readonly string[]): void => (ids.length ? localStorage.setItem(STARTING, JSON.stringify(ids)) : localStorage.removeItem(STARTING));

/** Mods that were starting when the last window ended: turned off before any starts now. */
export async function turnOffCrashed(client: SocketClient): Promise<ReadonlySet<string>> {
  const ids = read();
  write([]);
  await Promise.all(ids.map((id) => client.api.plugins.modFailed(id, 'The window stopped while this mod started, so Beluga turned the plugin off.').catch(() => undefined)));
  return new Set(ids);
}

/** Note that a mod starts now; the note goes once the window has kept answering for a moment. */
export function markStarting(id: string): void {
  write([...new Set([...read(), id])]);
  setTimeout(() => write(read().filter((x) => x !== id)), ALIVE_MS);
}
/** The window goes on purpose (a reload, a quit): not a crash. */
window.addEventListener('pagehide', () => write([]));
