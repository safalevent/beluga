import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import type { Notice } from '../src/core/work-store.js';
import { type ScreenAction, initialAppState, reduceApp } from '../src/client/screen.js';
import { canPutAway, isOnlyNews } from '../src/companion/needs-you.js';
import { demoFactory } from '../src/machines/demo.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { bellCount, isCovered, noticeNeedView, waitingList } from '../packages/mac/src/layout/waiting-model.js';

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
const notice = (over: Partial<Notice>): Notice => ({ id: 1, kind: 'needsYou', title: 't', body: '', ts: 1, read: false, ...over });

const envAsk = (s: AppState): AppState => ({
  ...s,
  team: { ...s.team, envAsks: [{ id: 'te_ask12345', peerId: 'mia', name: 'mia', projectId: 'p1', projectName: 'beluga', wants: [{ path: '.env', keys: ['A', 'B'] }], at: 100 }] },
});

describe('the bell’s Waiting for you', () => {
  it('a teammate’s ask for env keys opens the sheet with every name, and its project page (BLG-1363)', () => {
    const [w] = waitingList(envAsk(base()));
    expect(w!.item.id).toBe('team-env:te_ask12345');
    expect(w!.sheet).toEqual({ kind: 'team_env_pick', mode: 'ask', id: 'te_ask12345' });
    expect(w!.view).toEqual({ kind: 'project', id: 'p1' });
    expect(w!.place).toBe('beluga');
    expect(w!.surface.map((a) => [a.label, a.args])).toEqual([
      ['Send 2 Keys', ['te_ask12345', 'once']],
      ['Don’t Send', ['te_ask12345', 'never']],
    ]);
  });

  it('an ask in a chat put off till later is not on the bell till its time, as on the phone (BLG-74)', () => {
    const later = apply(base(), { type: 'triage_set', channel: 'ws:auth', record: { snoozed: { at: 1, until: Date.now() + 3_600_000, seen: [] } } }, question('q1', 'ws:auth'));
    expect(waitingList(later)).toEqual([]);
    expect(bellCount(later)).toBe(0);
    const back = apply(later, { type: 'triage_set', channel: 'ws:auth', record: { backAt: 2 } });
    expect(waitingList(back).map((w) => w.item.id)).toEqual(['question:q1']);
  });

  it('a notice about a waiting request is left out of the history and never counted twice', () => {
    const s = { ...teamUp(base()), inbox: [notice({ id: 2, need: 'team:mia:p1' }), notice({ id: 1, kind: 'done', tag: undefined })] } as AppState;
    const waiting = waitingList(s);
    expect(isCovered(s.inbox[0]!, waiting)).toBe(true);
    expect(isCovered(s.inbox[1]!, waiting)).toBe(false);
    expect(bellCount(s, waiting)).toBe(2);
  });

  it('Clear All takes what only needs a Got It, never what asks for an answer', () => {
    const news = { ...demoFactory(1), news: [{ id: 'n1', sentinel: 's', title: 'Nightly', body: '', ok: true, at: 1 }] };
    const s = apply(teamUp(base()), question('q1', 'ws:auth'), { type: 'factories', factories: [news] });
    const ids = (which: typeof canPutAway): string[] => waitingList(s).filter((w) => which(w.item)).map((w) => w.item.id.split(':')[0]!);
    expect(ids(() => true)).toEqual(expect.arrayContaining(['question', 'team', 'factory-knock', 'factory-join', 'factory-news']));
    expect(ids(isOnlyNews)).toContain('factory-news');
    for (const id of ids(canPutAway)) expect(['factory-news', 'factory-parked', 'factory-pickup', 'factory-waits']).toContain(id);
  });

  it('a past notice about a request opens where it’s answered, even once it’s gone', () => {
    const s = base();
    expect(noticeNeedView(s, notice({ need: 'team:mia:p1' }))).toEqual({ kind: 'tasks', projectId: 'p1' });
    expect(noticeNeedView(s, notice({ need: 'gwq:t1' }))).toEqual({ kind: 'requests' });
    expect(noticeNeedView(s, notice({ kind: 'done' }))).toBeUndefined();
  });
});
