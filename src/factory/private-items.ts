import path from 'node:path';
import type { DomainState } from '../core/store.js';

/**
 * What a member's app is sent, without other members' private items (BLG-1710). The state has dozens of
 * maps and lists about workspaces (sizes, pull requests, the log, approvals, terminals…), and gets new
 * ones often, so this names none of them: whatever is keyed by a private item, or is about one, is
 * left out, and any other text has its id and its folder masked.
 */

/** Fields that say what an object is about: one that names a private item goes, the whole object. */
const ABOUT: ReadonlySet<string> = new Set(['id', 'channel', 'workspaceId', 'wsId', 'ws', 'workspace', 'home', 'topic', 'path', 'worktreePath', 'cwd', 'sentinelId']);
const MASK = 'private';
/** Names shorter than this are too common to look for in a sentence. */
const NAME_MIN = 3;
/** Members × what they may not see: only the last few are kept. */
const KEPT_VEILS = 32;

export interface Veil {
  /** `value` without private items; undefined when it is itself about one. The same object when nothing was. */
  readonly clean: <T>(value: T) => T | undefined;
  /** The same for what may change later (a call's answer): nothing of it is remembered. */
  readonly cleanOnce: <T>(value: T) => T | undefined;
  /** Whether a sentence names one, by its id, folder or name. */
  readonly names: (text: string) => boolean;
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anyOf = (words: readonly string[]): RegExp | undefined =>
  words.length ? new RegExp(`(?<![A-Za-z0-9])(?:${[...words].sort((a, b) => b.length - a.length).map(escaped).join('|')})(?![A-Za-z0-9_-])`, 'g') : undefined;

/** The folders only private items work in: one shared with something they may see (a project's own) isn't private. */
function privateFolders(state: Pick<DomainState, 'projects'>, hidden: ReadonlySet<string>): string[] {
  const all = state.projects.flatMap((p) => p.workspaces);
  const seen = [...state.projects.map((p) => p.root), ...all.filter((w) => !hidden.has(w.id)).map((w) => w.path)].filter(Boolean);
  const holdsSeen = (dir: string): boolean => seen.some((s) => s === dir || s.startsWith(dir + path.sep));
  return [...new Set(all.filter((w) => hidden.has(w.id) && w.path && !holdsSeen(w.path)).map((w) => w.path))];
}

const veils = new Map<string, Veil>();

/** What hides `hidden` (AccessBook.hiddenFrom). */
export function veilOf(state: Pick<DomainState, 'projects'>, hidden: ReadonlySet<string>): Veil {
  const folders = privateFolders(state, hidden);
  const names = state.projects.flatMap((p) => p.workspaces).filter((w) => hidden.has(w.id) && (w.name?.length ?? 0) >= NAME_MIN).map((w) => w.name);
  const key = JSON.stringify([[...hidden].sort(), folders, names]);
  const had = veils.get(key);
  if (had) return had;
  const veil = makeVeil([...hidden, ...folders], names);
  veils.set(key, veil);
  if (veils.size > KEPT_VEILS) veils.delete(veils.keys().next().value!);
  return veil;
}

function makeVeil(refs: readonly string[], names: readonly string[]): Veil {
  const ref = anyOf(refs);
  const named = anyOf([...refs, ...names]);
  const has = (text: string): boolean => ref !== undefined && text.search(ref) >= 0;
  const cleaner = (done: WeakMap<object, { readonly out: unknown }>) => {
    const clean = (value: unknown): unknown => {
      if (typeof value === 'string') return has(value) ? value.replace(ref!, MASK) : value;
      if (!value || typeof value !== 'object') return value;
      const before = done.get(value);
      if (before) return before.out;
      const out = Array.isArray(value) ? cleanList(value) : cleanObject(value as Record<string, unknown>);
      done.set(value, { out });
      return out;
    };
    const cleanList = (list: readonly unknown[]): readonly unknown[] => {
      // A list of ids loses the private ones; a list of sentences keeps its length, masked.
      const kept = list.filter((x) => !(typeof x === 'string' && !/\s/.test(x) && has(x)));
      const out = kept.map(clean).filter((x, i) => x !== undefined || kept[i] === undefined);
      return out.length === list.length && out.every((x, i) => x === list[i]) ? list : out;
    };
    const cleanObject = (o: Record<string, unknown>): Record<string, unknown> | undefined => {
      const entries = Object.entries(o);
      if (entries.some(([k, v]) => typeof v === 'string' && ABOUT.has(k) && has(v))) return undefined;
      const out = entries.flatMap(([k, v]): Array<[string, unknown]> => {
        if (has(k)) return [];
        const next = clean(v);
        return next === undefined && v !== undefined ? [] : [[k, next]];
      });
      return out.length === entries.length && out.every(([, v], i) => v === entries[i]![1]) ? o : Object.fromEntries(out);
    };
    return clean;
  };
  // The store never changes an object in place: a part that is as it was isn't looked through again.
  const remembered = cleaner(new WeakMap());
  return { clean: <T>(value: T) => remembered(value) as T | undefined, cleanOnce: <T>(value: T) => cleaner(new WeakMap())(value) as T | undefined, names: (text) => named !== undefined && text.search(named) >= 0 };
}
