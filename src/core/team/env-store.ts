import path from 'node:path';
import { readJson, writeJson } from '../../net/mesh/files.js';
import type { TeamEnvShare, TeamEnvVersion } from '../../shared/team-env.js';
import type { Book, BookEntry, WireFile } from './env-book.js';

/**
 * What env-share.ts keeps between runs (`~/.beluga/team-env.json`, 0600): never a value. Each key's
 * version here with a fingerprint of the value it had then; teammates' last word (their link's
 * fingerprints); shares waiting on you, and the versions you said Not Now to; Always for This Team;
 * the asks said no to; the keys not to offer again.
 */

/** A share waiting here, with each key's version (`path\0key` → it). */
export interface ShareRec extends TeamEnvShare {
  readonly v: Readonly<Record<string, TeamEnvVersion>>;
}

export interface EnvKept {
  always: string[];
  declinedByThem: Record<string, string>;
  declinedByMe: Record<string, string>;
  /** Project id → its book. */
  book: Record<string, Book>;
  /** Link id → what that teammate last said they have, and when. */
  seen: Record<string, { readonly files: readonly WireFile[]; readonly at: number }>;
  shares: ShareRec[];
  /** Project id → `path\0key` → the version you said Not Now to (a newer one asks again). */
  skipped: Record<string, Record<string, Pick<TeamEnvVersion, 'l' | 'a'>>>;
  /**
   * Link id → keys (`path\0key`) not offered from that teammate again (BLG-1363): you said Not Now,
   * left them unticked, or they didn't send them. A key they add later is offered.
   */
  passed: Record<string, string[]>;
}

export const emptyKept = (): EnvKept => ({ always: [], declinedByThem: {}, declinedByMe: {}, book: {}, seen: {}, shares: [], skipped: {}, passed: {} });

const MAX_SHARES = 50;
/** Keys passed over per teammate, at most (the oldest go first). */
export const MAX_PASSED = 2000;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strings = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(obj(v)).filter(([, x]) => typeof x === 'string')) as Record<string, string>;
const isEntry = (e: unknown): e is BookEntry => {
  const x = obj(e);
  return typeof x.l === 'number' && typeof x.a === 'string' && typeof x.at === 'number' && typeof x.h === 'string';
};

export function loadKept(dir: string | null): EnvKept {
  if (!dir) return emptyKept();
  const raw = obj(readJson(path.join(dir, 'team-env.json')));
  const book = Object.fromEntries(Object.entries(obj(raw.book)).map(([pid, b]) => [pid, Object.fromEntries(Object.entries(obj(b)).filter(([, e]) => isEntry(e))) as Book]));
  const seen = Object.fromEntries(Object.entries(obj(raw.seen)).filter(([, s]) => Array.isArray(obj(s).files) && typeof obj(s).at === 'number')) as EnvKept['seen'];
  const shares = (Array.isArray(raw.shares) ? raw.shares : []).filter((s): s is ShareRec => typeof obj(s).id === 'string' && Array.isArray(obj(s).keys) && typeof obj(s).projectId === 'string').slice(-MAX_SHARES);
  const skipped = Object.fromEntries(Object.entries(obj(raw.skipped)).map(([pid, k]) => [pid, obj(k) as Record<string, Pick<TeamEnvVersion, 'l' | 'a'>>]));
  const passed = Object.fromEntries(Object.entries(obj(raw.passed)).flatMap(([link, keys]) => (Array.isArray(keys) ? [[link, keys.filter((k): k is string => typeof k === 'string').slice(-MAX_PASSED)]] : [])));
  return {
    always: Array.isArray(raw.always) ? raw.always.filter((p): p is string => typeof p === 'string') : [],
    declinedByThem: strings(raw.declinedByThem),
    declinedByMe: strings(raw.declinedByMe),
    book,
    seen,
    shares,
    skipped,
    passed,
  };
}

export function saveKept(dir: string | null, kept: EnvKept): void {
  if (dir) writeJson(path.join(dir, 'team-env.json'), { ...kept, shares: kept.shares.slice(-MAX_SHARES) });
}
