import { describe, expect, it } from 'vitest';
import { LiveApps, MAX_LIVE_APPS, type Place } from '../packages/mac/src/chat/mcp-app/live-apps.js';

/** The apps of a window with room for `limit`, each free to open by itself unless said otherwise. */
function windowOf(ids: string, limit = 2, auto = true) {
  const held = new Set<string>();
  const apps = new LiveApps(limit);
  const add = (id: string, opens: boolean): void => {
    apps.add(id, () => held.has(id));
    apps.setAuto(id, opens);
  };
  for (const id of ids) add(id, auto);
  return {
    apps,
    held,
    add,
    /** Where apps are now, as one look at the screen. → the live ones. */
    look(places: Record<string, Place>): string {
      for (const [id, place] of Object.entries(places)) apps.see(id, place);
      apps.settle();
      return this.live();
    },
    live: () => [...ids].filter((id) => apps.isLive(id)).join(''),
  };
}

describe('which MCP Apps are live', () => {
  it('opens the apps on or near the screen, never the others', () => {
    const w = windowOf('abcd', 4);
    expect(w.look({ a: 'away', b: 'near', c: 'on' })).toBe('bc');
  });

  it('keeps to the limit however many are on the screen, and leaves those it opened alone', () => {
    const w = windowOf('abcdef');
    const first = w.look({ a: 'on', b: 'on', c: 'on', d: 'on', e: 'near', f: 'away' });
    expect(first).toHaveLength(2);
    expect(w.look({ f: 'on' })).toBe(first);
  });

  it('never closes what you opened, nor one held (fullscreen, focus)', () => {
    const w = windowOf('ab');
    w.look({ a: 'on', b: 'on' });
    w.apps.open('a');
    w.look({ a: 'away' });
    w.held.add('b');
    w.apps.close('a');
    w.apps.close('b');
    expect(w.live()).toBe('ab');
  });

  it('an app gone from the chat leaves its place to one that waits', () => {
    const w = windowOf('abc');
    w.look({ a: 'on', b: 'on', c: 'on' });
    const [gone] = w.live();
    w.apps.remove(gone!);
    w.apps.settle();
    expect(w.live()).toHaveLength(2);
    expect(w.apps.isLive(gone!)).toBe(false);
  });

  it('stays within the limit of a window through any scrolling', () => {
    const ids = Array.from({ length: 30 }, (_, i) => String(i));
    const apps = new LiveApps();
    for (const id of ids) {
      apps.add(id, () => false);
      apps.setAuto(id, true);
    }
    for (let top = 0; top < 30; top++) {
      ids.forEach((id, i) => apps.see(id, i >= top && i < top + 3 ? 'on' : i === top + 3 || i === top - 1 ? 'near' : 'away'));
      apps.settle();
      const live = ids.filter((id) => apps.isLive(id));
      expect(live.length).toBeLessThanOrEqual(MAX_LIVE_APPS);
      expect(live).toEqual(expect.arrayContaining(ids.slice(top, top + 3)));
    }
  });
});
