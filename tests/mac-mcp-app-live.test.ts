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

  it('keeps an app that left the screen while there is room', () => {
    const w = windowOf('ab');
    w.look({ a: 'on' });
    expect(w.look({ a: 'away', b: 'on' })).toBe('ab');
  });

  it('gives an app that comes on the screen the place of the one longest off it', () => {
    const w = windowOf('abc');
    w.look({ a: 'on' });
    w.look({ b: 'on' });
    w.look({ b: 'away' });
    w.look({ a: 'away' });
    expect(w.look({ c: 'on' })).toBe('ac');
  });

  it('an app only near the screen takes the place of one far from it, never of one as near', () => {
    const w = windowOf('abc');
    w.look({ a: 'near', b: 'near' });
    expect(w.look({ c: 'near' })).toBe('ab');
    expect(w.look({ a: 'away' })).toBe('bc');
  });

  it('opens an app with nothing to show only when you ask', () => {
    const w = windowOf('a', 2, false);
    expect(w.look({ a: 'on' })).toBe('');
    w.apps.open('a');
    expect(w.live()).toBe('a');
  });

  it('keeps an app live when its result comes back with nothing for it', () => {
    const w = windowOf('a');
    w.look({ a: 'on' });
    w.apps.setAuto('a', false);
    expect(w.look({ a: 'near' })).toBe('a');
  });

  it('releases an app its result closes, and one that waits takes its place', () => {
    const w = windowOf('abc');
    w.look({ a: 'on', b: 'on', c: 'on' });
    expect(w.live()).toBe('bc');
    w.apps.close('b');
    expect(w.live()).toBe('ac');
    // It opens again only when you ask.
    w.look({ a: 'away', c: 'away' });
    w.look({ b: 'away' });
    expect(w.look({ b: 'on' })).toBe('ac');
    w.apps.open('b');
    expect(w.apps.isLive('b')).toBe(true);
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

  it('a click opens at the limit: an app off the screen gives way first, else the one longest on it', () => {
    const w = windowOf('abc');
    w.look({ a: 'on' });
    w.look({ b: 'on' });
    w.look({ c: 'on' });
    w.apps.open('c');
    expect(w.live()).toBe('bc');

    const off = windowOf('abc');
    off.look({ a: 'on' });
    off.look({ b: 'near' });
    off.look({ c: 'on' });
    off.apps.open('b');
    expect(off.live()).toHaveLength(2);
    expect(off.apps.isLive('b')).toBe(true);
  });

  it('never releases what you opened while it is on the screen, nor one held (fullscreen, focus)', () => {
    const w = windowOf('abcd');
    w.look({ a: 'on', b: 'on', c: 'on', d: 'on' });
    w.apps.open('a');
    w.apps.open('b');
    w.apps.open('c');
    // Your own clicks are the one way past the limit.
    expect(w.live()).toBe('abc');
    // It ends as soon as one of them may go.
    expect(w.look({ a: 'away' })).toBe('bc');

    const h = windowOf('abc', 1);
    h.look({ a: 'on' });
    h.held.add('a');
    expect(h.look({ a: 'away', b: 'on' })).toBe('a');
    h.held.clear();
    expect(h.look({ c: 'near' })).toBe('b');
  });

  it('an app released after you opened it waits for a click again when it has nothing to show', () => {
    const w = windowOf('a', 1, false);
    w.apps.see('a', 'on');
    w.apps.open('a');
    w.add('b', true);
    w.look({ a: 'away', b: 'on' });
    expect(w.live()).toBe('');
    expect(w.look({ b: 'away', a: 'on' })).toBe('');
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

  it('tells who listens only when the live ones change', () => {
    const w = windowOf('ab');
    let told = 0;
    const stop = w.apps.subscribe(() => told++);
    w.look({ a: 'on' });
    w.look({ a: 'near' });
    expect(told).toBe(1);
    stop();
    w.look({ b: 'on' });
    expect(told).toBe(1);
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
