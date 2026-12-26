import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { belugaHome } from './home.js';

/**
 * Needs-you items you dismissed without answering (BLG-359), by id: they leave the phone's list,
 * the Mac's "Waiting for you" and its notifications, and stay gone across restarts. An id the
 * Mac no longer has waiting is dropped the next time you dismiss something, so the file stays small.
 */

const KEEP = 300;

export const dismissedNeedsPath = (): string => path.join(belugaHome(), 'dismissed-needs.json');

export function loadDismissedNeeds(file: string = dismissedNeedsPath()): string[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x.length <= 300).slice(-KEEP) : [];
  } catch {
    return [];
  }
}

/**
 * A factory's news, by ids never used twice. They're remembered while the factory's list isn't here
 * (it comes a while after a start), so dismissing something then doesn't bring them back.
 */
const ONCE = /^factory-(news|parked|pickup):/;

/** The list after dismissing `ids`: what was dismissed and still waits (`live`), plus them. */
export function withDismissed(was: readonly string[], ids: readonly string[], live: ReadonlySet<string>): string[] {
  return [...was.filter((d) => !ids.includes(d) && (live.has(d) || ONCE.test(d))), ...ids].slice(-KEEP);
}

export function saveDismissedNeeds(ids: readonly string[], file: string = dismissedNeedsPath()): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(ids)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // Not saved: it's still dismissed until Beluga restarts.
  }
}
