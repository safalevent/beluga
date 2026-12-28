import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import { type ScreenAction, initialAppState, reduceApp } from '../src/client/screen.js';
import { canPutAway, isOnlyNews } from '../src/companion/needs-you.js';
import { demoFactory } from '../src/machines/demo.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { waitingList } from '../packages/mac/src/layout/waiting-model.js';

/** The bell's "Waiting for you" (packages/mac/src/layout/waiting-model.ts, BLG-255). */

const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', branch: 'klaud/w', base: 'origin/main',
  createdAt: 1, projectId: 'p1', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over,
});
const api: Project = { id: 'p1', name: 'beluga', root: '/p', base: 'origin/main', workspaces: [ws({ id: 'main', name: 'main', kind: 'main' }), ws({ id: 'auth', name: 'add-auth' })] };

const apply = (s: AppState, ...actions: Array<Action | ScreenAction>): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const base = (): AppState => apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: [api] });
const question = (qid: string, channel: string): Action => ({
  type: 'question_add',
  question: { qid, requestId: 'r1', owner: 'me', channel, picked: {}, question: { kind: 'question', questions: [{ question: 'Which one?', header: '', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false }] } },
});
const teamUp = (s: AppState): AppState => ({ ...s, team: { ...s.team, offers: [{ peerId: 'mia', name: 'mia', projectId: 'p1', repo: 'acme/beluga', state: 'invited', at: 100 }] } });

describe('the bell’s Waiting for you', () => {
  it('Clear All takes what only needs a Got It, never what asks for an answer', () => {
    const news = { ...demoFactory(1), news: [{ id: 'n1', sentinel: 's', title: 'Nightly', body: '', ok: true, at: 1 }] };
    const s = apply(teamUp(base()), question('q1', 'ws:auth'), { type: 'factories', factories: [news] });
    const ids = (which: typeof canPutAway): string[] => waitingList(s).filter((w) => which(w.item)).map((w) => w.item.id.split(':')[0]!);
    expect(ids(() => true)).toEqual(expect.arrayContaining(['question', 'team', 'factory-knock', 'factory-join', 'factory-news']));
    expect(ids(isOnlyNews)).toContain('factory-news');
    for (const id of ids(canPutAway)) expect(['factory-news', 'factory-parked', 'factory-pickup', 'factory-waits']).toContain(id);
  });
});
