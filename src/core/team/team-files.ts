import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { rebase, refOf, splitRef } from './account.js';

/**
 * teams.json as it travels with your network (BLG-1476). Each link says which computer of yours has
 * its project (`machine`) and the project's id there; links from before say neither and are the
 * computer's that wrote the file. Offers are keyed as the writer keyed them, and `at` says who that
 * was, so the computer that reads it next keys every project as it means it (account.ts).
 */

/** What a computer of yours that isn't you sends waits here (not with your network: it stays with the computer). */
export const RELAY_OUTBOX = 'team-relay-outbox.json';
const OUTBOX = 'team-outbox.json';

interface DiskLink {
  readonly id: string;
  readonly peerId: string;
  readonly projectId: string;
  readonly machine?: string;
  readonly theirProject: string;
  readonly since: number;
}

interface DiskOffer {
  readonly peerId: string;
  readonly projectId: string;
}

export interface LoadedTeams<L, O> {
  readonly links: L[];
  readonly offers: O[];
  /** A project key as the writer wrote it, as this computer keys it (rosters' keys). */
  readonly rekey: (ref: string) => string;
  /** Written by another computer, or from before links said where: write it again now. */
  readonly stale: boolean;
}

/** teams.json in `dir`, keyed as the computer `here` keys projects. */
export function loadTeams<L extends DiskLink, O extends DiskOffer>(dir: string, here: string | undefined): LoadedTeams<L, O> | undefined {
  const saved = readJson(path.join(dir, 'teams.json')) as { links?: unknown; offers?: unknown; at?: unknown } | undefined;
  if (!saved || typeof saved !== 'object') return undefined;
  const writer = typeof saved.at === 'string' ? saved.at : here;
  const raw = Array.isArray(saved.links) ? (saved.links as L[]).filter((l) => l && typeof l.id === 'string' && typeof l.peerId === 'string' && typeof l.projectId === 'string') : [];
  const links = raw.map((l) => {
    const machine = typeof l.machine === 'string' ? l.machine : writer;
    return { ...l, projectId: refOf(here, machine, l.projectId), ...(machine ? { machine } : {}), theirProject: typeof l.theirProject === 'string' ? l.theirProject : '' };
  });
  const offers = (Array.isArray(saved.offers) ? (saved.offers as O[]).filter((o) => o && typeof o.peerId === 'string' && typeof o.projectId === 'string') : []).map((o) => ({ ...o, projectId: rebase(o.projectId, writer, here) }));
  const stale = Boolean(here) && (writer !== here || raw.some((l) => typeof l.machine !== 'string'));
  return { links, offers, rekey: (ref) => rebase(ref, writer, here), stale };
}

export function saveTeams(dir: string, here: string | undefined, links: readonly DiskLink[], offers: readonly DiskOffer[]): void {
  const disk = links.map((l) => {
    const { machine, projectId } = splitRef(here, l.projectId);
    return { ...l, projectId, ...(machine ? { machine } : {}) };
  });
  writeJson(path.join(dir, 'teams.json'), { ...(here ? { at: here } : {}), links: disk, offers });
}

/** This computer is you again: what it sent while it wasn't waits with the rest (the same frames, the same friends). */
export function takeRelayOutbox(dir: string): void {
  const file = path.join(dir, RELAY_OUTBOX);
  if (!existsSync(file)) return;
  const relayed = readJson(file);
  const mine = readJson(path.join(dir, OUTBOX));
  try {
    if (Array.isArray(relayed) && relayed.length) writeJson(path.join(dir, OUTBOX), [...(Array.isArray(mine) ? mine : []), ...relayed]);
    rmSync(file, { force: true });
  } catch {
    // Best effort: it's read again the next time.
  }
}
