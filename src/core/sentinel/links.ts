import type { Sentinel } from './model.js';

/** Sentinels that work together: one starts another (its trigger, a step, a button in its table). Pure; the screens name them before an unlock. */

type Linked = Pick<Sentinel, 'id' | 'name' | 'steps' | 'trigger'>;

/** What a sentinel names, by id or name. */
export const namedBy = (s: Pick<Sentinel, 'steps' | 'trigger'>): string[] =>
  [s.trigger.kind === 'after' ? s.trigger.sentinelId : undefined, ...s.steps.flatMap((st) => (st.kind === 'trigger' ? [st.sentinelId] : st.kind === 'measure' ? st.metrics.flatMap((m) => (m.columns ?? []).map((c) => (c.type === 'action' ? c.sentinel : undefined))) : []))].filter((ref): ref is string => Boolean(ref));

/** Everything `id` works together with, through any of them, itself left out. `all`: one person's. */
export function linkedWith<T extends Linked>(all: readonly T[], id: string): T[] {
  const of = (ref: string): T | undefined => all.find((s) => s.id === ref) ?? all.find((s) => s.name.toLowerCase() === ref.trim().toLowerCase());
  const edges = all.flatMap((s) => namedBy(s).flatMap((ref) => (of(ref) ? [[s.id, of(ref)!.id] as const] : [])));
  const seen = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [a, b] of edges) {
      if (seen.has(a) === seen.has(b)) continue;
      seen.add(a).add(b);
      grew = true;
    }
  }
  seen.delete(id);
  return all.filter((s) => seen.has(s.id));
}
