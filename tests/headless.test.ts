import { afterEach, describe, expect, it } from 'vitest';
import { idleWhenWatched, deliver } from '../src/companion/push.js';
import { parseConfig } from '../src/config.js';
import { clearDaemonInfo, releaseLock } from '../src/daemon/files.js';
import { type RunningDaemon, startDaemon } from '../src/daemon/main.js';
import './no-public-peers.js';

/**
 * A server, or a Mac with the app closed: no window is attached. Nothing may wait for one, and
 * what a window would have shown goes to the phone (BLG-645).
 */

const running: RunningDaemon[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  clearDaemonInfo();
  releaseLock();
});

const startAlone = async (opts: Partial<Parameters<typeof startDaemon>[1]> = {}): Promise<RunningDaemon> => {
  const d = await startDaemon(parseConfig(['--no-agent', '--tunnel', 'none', '--name', 'kay']), { version: '1.0.0', keepAlive: true, ...opts });
  running.push(d);
  return d;
};

/** Settles within `ms`, or says it hung. */
const quickly = <T,>(p: Promise<T>, ms = 1500): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('hung waiting for a screen')), ms))]);

describe('what needed a window, with none attached', () => {
  it("answers every screen capability at once instead of waiting: copy, zoom, raise, notify", async () => {
    const d = await startAlone();
    for (const cap of ['copyText', 'zoom', 'raise', 'openExternal', 'readClipboardImage', 'notify', 'drawPreview'] as const) {
      await expect(quickly(d.server.callCap(cap, []))).rejects.toThrow(/No screen can/);
    }
    expect(() => d.server.notify([{ title: 'Done', body: 'All tests pass', sound: false }])).not.toThrow();
    // The session's own uses: a window to the front, text size.
    await expect(quickly(d.core.session.showOnScreens({ type: 'navigate', view: { kind: 'room' } }))).resolves.toBe(false);
    await expect(quickly(d.core.session.zoom('in'))).resolves.toBeUndefined();
  });
});

describe('telling the phone when no window is open', () => {
  it('ignores the keyboard while no window is attached: someone typing on the server is not you at Beluga', async () => {
    let windows = 0;
    const idle = idleWhenWatched(() => windows, async () => 1_000);
    expect(await idle()).toBeUndefined();
    const ctx = { linked: false, onScreen: new Set<string>(), inFront: false, macFront: false, canPush: true };
    const none = await idle();
    expect(deliver({ kind: 'needsYou' }, { ...ctx, ...(none !== undefined ? { macIdleMs: none } : {}) })).toBe('push');
    windows = 1;
    const used = await idle();
    expect(used).toBe(1_000);
    expect(deliver({ kind: 'needsYou' }, { ...ctx, macIdleMs: used! })).toBe('held');
  });
});
