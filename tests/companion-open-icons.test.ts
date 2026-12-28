
import { describe, expect, it, vi } from 'vitest';
import { COMPANION_API } from '../src/ipc/companion-api.js';
import { COMPANION_HANDLERS } from '../src/ipc/companion-handlers.js';
import { type DomainState, Store, initialState } from '../src/core/store.js';
import type { Intent } from '../src/core/intents.js';
import type { Session } from '../src/core/session.js';

/** Open on your Mac (BLG-40) and projects' icons for the phone (BLG-45). */

function state(): DomainState {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'landing', root: '/x/landing', base: 'main', workspaces: [{ id: 'w1', projectRoot: '/x/landing', projectId: 'p1', name: 'auth', path: '/x/landing/.w/w1', kind: 'worktree', createdAt: 1, external: false }] }] as never });
  return store.getState();
}

describe('Open on your Mac', () => {
  const st = state();

  it('tells every screen where to go and raises the window, or says why not', async () => {
    const shown: Intent[] = [];
    const session = (raised: boolean) =>
      ({
        store: { getState: () => st },
        workspaces: { ensureLoaded: vi.fn() },
        showOnScreens: async (intent: Intent) => {
          shown.push(intent);
          return raised;
        },
      }) as unknown as Session;
    const target = COMPANION_API['companion.openOnMac'].args.parse([{ topic: 'conv:ws:w1' }])[0];
    expect(await COMPANION_HANDLERS['companion.openOnMac'](session(true), target)).toEqual({ opened: true });
    expect(shown).toEqual([{ type: 'navigate', view: { kind: 'workspace', id: 'w1', tab: 'chat' } }]);
    expect(await COMPANION_HANDLERS['companion.openOnMac'](session(false), target)).toEqual({ opened: false, why: 'Beluga isn’t open on your Mac' });
    expect(await COMPANION_HANDLERS['companion.openOnMac'](session(true), { topic: 'plan:gone' })).toMatchObject({ opened: false });
    expect(COMPANION_API['companion.openOnMac'].args.safeParse([{}]).success).toBe(false);
    expect(COMPANION_API['companion.openOnMac'].args.safeParse([{ topic: 'conv:ws:w1', path: '/etc' }]).success).toBe(false);
  });
});
