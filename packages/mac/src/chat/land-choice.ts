import { useEffect } from 'react';
import { type WhenDonePick, whenDoneOf } from '@beluga/shared/when-done.js';
import { useApi, useApp } from '../lib/beluga.js';

/**
 * When done, per project (BLG-973): kept by the daemon as the project's own default
 * (`projects.setWhenDone`, Project Settings), so a chat's worktree and a board task follow it too.
 * A pick in the new-worktree box's "When done" is that same value: picking the global one clears it.
 *
 * Before that, the pick was kept here in localStorage (the projects it was on for). That list is
 * moved into the daemon once, then dropped.
 */
const OLD_KEY = 'beluga.landOnBase';

/** Remember a pick in the new-worktree box as the project's When done default (no change: nothing sent). */
export function rememberLand(api: ReturnType<typeof useApi>, project: { readonly id: string; readonly scripts?: { readonly whenDone?: WhenDonePick } }, global: WhenDonePick | undefined, pick: WhenDonePick): void {
  if (whenDoneOf(project.scripts?.whenDone, global) === pick) return;
  void api.projects.setWhenDone(project.id, pick === whenDoneOf(undefined, global) ? null : pick).catch(() => undefined);
}

function oldList(): string[] {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(OLD_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Once: the projects this window had Straight to main on for become that project's default, unless one is set already. */
export function useMoveLandChoices(): void {
  const api = useApi();
  const projects = useApp((st) => st.projects);
  const ready = projects.length > 0;
  useEffect(() => {
    if (!ready) return;
    const ids = oldList();
    if (!ids.length) return;
    for (const p of projects) if (ids.includes(p.id) && !p.scripts?.whenDone) void api.projects.setWhenDone(p.id, 'land').catch(() => undefined);
    try {
      localStorage.removeItem(OLD_KEY);
    } catch {
      // Tried again next start.
    }
  }, [ready]);
}
