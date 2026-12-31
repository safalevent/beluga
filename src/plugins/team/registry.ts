import type { PluginTeams } from './plugin-teams.js';

/** A session's plugins for teams, and who waits for them: the team boards start before the plugins do. */
const all = new WeakMap<object, PluginTeams>();
const waiting = new WeakMap<object, Set<(t: PluginTeams) => void>>();

export function attachPluginTeams(session: object, teams: PluginTeams): void {
  all.set(session, teams);
  for (const fn of waiting.get(session) ?? []) fn(teams);
}
export const detachPluginTeams = (session: object): void => void all.delete(session);
export const pluginTeamsOf = (session: object): PluginTeams | undefined => all.get(session);

export function needPluginTeams(session: object): PluginTeams {
  const t = all.get(session);
  if (!t) throw new Error('Plugins need the Beluga app (its daemon)');
  return t;
}

/** Calls `fn` with them, now or once they are there → stops waiting. */
export function whenPluginTeams(session: object, fn: (t: PluginTeams) => void): () => void {
  const now = all.get(session);
  if (now) fn(now);
  const set = waiting.get(session) ?? new Set();
  waiting.set(session, set);
  set.add(fn);
  return () => void set.delete(fn);
}
