/**
 * Whether an update of a plugin may load its pages in this window again now (src/plugins/updates.ts):
 * the pages and the mod that asked to be asked (`beluga.beforeReload`) each say. The daemon asks
 * through this window's `mayReload`. Nothing here needs the window to load.
 */

type Ask = () => Promise<string>;
const asks = new Map<string, Set<Ask>>();
/** One that doesn't answer in time is busy: what it holds may be lost. Under the daemon's own wait. */
const ANSWER_MS = 5000;
const SAID_MAX = 120;

/** A page (or mod) of the plugin wants to be asked: `ask` says why not, or '' when it may. → stop asking it. */
export function onMayReload(plugin: string, ask: Ask): () => void {
  const all = asks.get(plugin) ?? new Set();
  asks.set(plugin, all.add(ask));
  return () => void all.delete(ask);
}

/** The first "not now" in this window, in words; '' when there is none. */
export async function mayReload(plugin: string): Promise<string> {
  const said = await Promise.all(
    [...(asks.get(plugin) ?? [])].map((ask) => {
      const late = new Promise<string>((resolve) => setTimeout(() => resolve('one of its pages did not answer.'), ANSWER_MS));
      return Promise.race([ask().catch(() => 'its page is in use.'), late]);
    }),
  );
  return (said.find(Boolean) ?? '').slice(0, SAID_MAX);
}

/** What a mod's function said, as a page's does it (page-script.ts). */
export const saidOf = (said: unknown): string => (said === false ? 'it is in use.' : typeof said === 'string' ? said : '');
