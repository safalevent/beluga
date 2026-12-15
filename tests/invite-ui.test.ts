import { describe, expect, it } from 'vitest';
import { type AppState } from '../src/core/store.js';
import { initialAppState as initialState, reduceApp as reduce } from '../src/client/screen.js';
import { inviteChoice, inviteMenu } from '../src/ui/invite-menus.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

const ws: Workspace = { id: 'w1', projectRoot: '/p', name: 'add-auth', path: '/wt', kind: 'worktree', branch: 'add-auth', createdAt: 1, projectId: 'p1', external: false };
const projects: Project[] = [
  { id: 'p1', name: 'bob-api', root: '/p', base: 'origin/main', workspaces: [ws] },
  { id: 'p2', name: 'landing', root: '/l', base: 'origin/main', workspaces: [] },
];
const me = { peerId: 'me', name: 'kay', shares: [], agent: true, host: true };
const mia = { peerId: 'm', name: 'mia', shares: [], agent: false, guest: true };

function room(): AppState {
  let s = reduce(initialState('r'), { type: 'projects', projects });
  s = reduce(s, { type: 'welcome', self: me });
  return reduce(s, { type: 'peers', peers: [me, mia] });
}

const link = { id: 'L1', scope: 'p1', label: 'bob-api', can: 'prompt' as const, knock: true, singleUse: true, createdAt: 0, used: 1, expiresAt: Date.now() + 121 * 60_000 };

describe('the Invite flow', () => {
  it('lists your links to turn off, and only the host can make them', () => {
    const s = reduce(room(), { type: 'link_set', link });
    expect(inviteMenu(s, inviteChoice('p1'), true).options.find((o) => o.id === 'il-revoke:L1')?.hint).toMatch(/expires in 2h · used by 1 · one person/);
    expect(inviteMenu(s, inviteChoice('p1'), false).options.map((o) => o.id)).toEqual(['close']);
  });
});
