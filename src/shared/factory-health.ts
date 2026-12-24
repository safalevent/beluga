import type { FactoryView, Health } from './factory.js';

/**
 * A factory's health notice, known by its problems and not by when they were checked: a factory checks
 * every few minutes, and the same problems must not come back after Got It. Built from the health line
 * alone, which every factory sends, so an older one is quiet too.
 */

const PREFIX = 'factory-health:';
/** Problems named in the id, at most: needs.dismiss takes 300 characters. */
const MOST = 30;
/** As long as a factory sends its line (runs-here.ts): one this long may end mid-problem. */
const LINE_MAX = 400;

const hash = (s: string): string => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

/** The number that moves by itself (free disk, open ports) isn't part of what the problem is. */
const steady = (problem: string): string => problem.replace(/^[\d.]+ GB free$/, 'low disk').replace(/^\d+ ports? still open/, 'ports still open');

function problemKeys(h: Health): string[] {
  if (h.level === 'ok') return [];
  const parts = h.line.replace(/^Locked · /, '').split(' · ');
  const whole = h.line.length >= LINE_MAX && parts.length > 1 ? parts.slice(0, -1) : parts;
  return [...new Set(whole.map((p) => hash(steady(p))))].sort().slice(0, MOST);
}

const idOf = (factory: string, keys: readonly string[]): string => `${PREFIX}${factory.slice(0, 16)}:${keys.join('.')}`;

export const healthNeedId = (factory: string, h: Health): string => idOf(factory, problemKeys(h));

/**
 * Your Got Its, after new factory views: a problem that cleared is forgotten, so it shows again if it
 * comes back, and the ones still there stay dismissed. The same list when nothing changed.
 */
export function dismissedAfterHealth(dismissed: readonly string[], factories: readonly FactoryView[]): readonly string[] {
  if (!dismissed.some((d) => d.startsWith(PREFIX))) return dismissed;
  const next = dismissed.flatMap((d) => {
    const f = factories.find((x) => x.health && d.startsWith(idOf(x.id, [])));
    if (!f?.health) return [d];
    const now = new Set(problemKeys(f.health));
    const kept = d.slice(idOf(f.id, []).length).split('.').filter((k) => now.has(k));
    return kept.length ? [idOf(f.id, kept)] : [];
  });
  return next.length === dismissed.length && next.every((d, i) => d === dismissed[i]) ? dismissed : next;
}
