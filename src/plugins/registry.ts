import type { Plugins } from './plugins.js';

/** Which plugins a session has (the daemon's), so the API and your agent's tools reach them. */
const all = new WeakMap<object, Plugins>();
export const attachPlugins = (session: object, plugins: Plugins): void => void all.set(session, plugins);
export const detachPlugins = (session: object): void => void all.delete(session);
export const pluginsOf = (session: object): Plugins | undefined => all.get(session);

export function needPlugins(session: object): Plugins {
  const p = all.get(session);
  if (!p) throw new Error('Plugins need the Beluga app (its daemon)');
  return p;
}
