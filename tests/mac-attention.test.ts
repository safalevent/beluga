import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import type { CcSession } from '../src/core/claude-code/model.js';
import type { Notice } from '../src/core/work-store.js';
import type { ChatTriage } from '../src/core/triage/model.js';
import { type ScreenAction, initialAppState, reduceApp } from '../src/client/screen.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { categoriesOf, dockCount, nextActive, groupWorking, needOf, projectTally, projectWorking, signalOf, statusWords, workspaceSignal } from '../packages/mac/src/layout/attention-model.js';

/** The sidebar's unread and needs-you marks (packages/mac/src/layout/attention-model.ts), and the core's unread counts behind them. */

const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', branch: 'klaud/w', base: 'origin/main',
  createdAt: 1, projectId: 'p1', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over,
});
const api: Project = {
  id: 'p1', name: 'api', root: '/p', base: 'origin/main',
  workspaces: [ws({ id: 'main', name: 'main', kind: 'main' }), ws({ id: 'auth', name: 'add-auth' }), ws({ id: 'hooks', name: 'webhooks' }), ws({ id: 'old', name: 'old', archived: true })],
};
const site: Project = { id: 'p2', name: 'site', root: '/s', base: 'origin/main', workspaces: [ws({ id: 'hero', name: 'new-hero', projectId: 'p2' })] };
const chats: Project = { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [ws({ id: 'q', name: 'How do deploys work?', kind: 'chat', projectId: 'chats' })] };

const apply = (s: AppState, ...actions: Array<Action | ScreenAction>): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const base = (): AppState =>
  apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: [chats, api, site] });
const run = (event: 'queued' | 'started' | 'done' | 'error' | 'awaiting_approval', channel = 'ws:auth', requestId = 'r1'): Action => ({ type: 'agent_event', owner: 'me', requestId, requester: 'me', event, text: event === 'done' ? 'All set.' : '', ts: 5, channel });
const view = (id: string): ScreenAction => ({ type: 'view', view: { kind: 'workspace', id, tab: 'chat' } });
const overview: ScreenAction = { type: 'view', view: { kind: 'overview' } };
const question = (qid: string, channel: string, kind: 'plan' | 'question' = 'question'): Action => ({
  type: 'question_add',
  question: { qid, requestId: 'r1', owner: 'me', channel, picked: {}, question: kind === 'plan' ? { kind: 'plan', plan: 'Do it' } : { kind: 'question', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] } },
});
const session = (over: Partial<CcSession>): CcSession => ({ id: 's1', title: 'fix', cwd: '/wt/hooks', projectId: 'p1', workspaceId: 'hooks', status: 'working', lastAt: 1, steps: 0, agents: [], ...over });

describe('the core counts what you missed', () => {
  it("counts Claude's answer when a run finishes in a workspace you aren't looking at", () => {
    let s = apply(base(), view('auth'), run('started'));
    expect(s.unread['ws:auth']).toBeUndefined();
    s = apply(s, overview, run('done'));
    expect(s.unread['ws:auth']).toBe(1);
    // Opening it reads it.
    expect(apply(s, view('auth')).unread['ws:auth']).toBeUndefined();
  });

  it('never counts a run that finishes while you look at it, nor counts one finish twice', () => {
    let s = apply(base(), view('auth'), run('started'), run('done'));
    expect(s.unread['ws:auth']).toBeUndefined();
    s = apply(base(), view('auth'), run('started'), overview, run('done'), run('done'));
    expect(s.unread['ws:auth']).toBe(1);
  });
});

describe('a conversation’s signal: needs you > unread > working > idle', () => {
  it('needs you for an approval, a question, a plan, a conflict or failed checks, until it is resolved', () => {
    const s = base();
    // A run that only says it waits for an approval (a friend's owner's, or one that's gone) is not yours to answer: nothing in the chat to act on.
    expect(needOf(apply(s, run('awaiting_approval')), 'ws:auth', 'auth')).toBeUndefined();
    expect(needOf(apply(s, { type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Bash', detail: '', channel: 'ws:auth' } }), 'ws:auth', 'auth')).toBe('approval');
    expect(needOf(apply(s, question('q1', 'ws:auth')), 'ws:auth', 'auth')).toBe('question');
    expect(needOf(apply(s, question('q1', 'ws:auth', 'plan')), 'ws:auth', 'auth')).toBe('plan');
    expect(needOf(apply(s, { type: 'conflicts', id: 'auth', files: ['a.ts'] }), 'ws:auth', 'auth')).toBe('conflict');
    const pr = { number: 1, url: 'u', state: 'OPEN' as const, title: 't', draft: false, checks: 'failing' as const };
    expect(needOf(apply(s, { type: 'pr', id: 'auth', pr }), 'ws:auth', 'auth')).toBe('checks');
    expect(needOf(apply(s, { type: 'pr', id: 'auth', pr: { ...pr, state: 'MERGED' } }), 'ws:auth', 'auth')).toBeUndefined();
    // Someone else's question is theirs.
    expect(needOf(apply(s, question('q1', 'ws:hooks')), 'ws:auth', 'auth')).toBeUndefined();
    // Answered: it no longer needs you.
    expect(needOf(apply(s, question('q1', 'ws:auth'), { type: 'question_remove', qid: 'q1' }), 'ws:auth', 'auth')).toBeUndefined();
  });

  it('keeps needing you after you open it, while the unread part clears', () => {
    let s = apply(base(), view('auth'), run('started'), overview, question('q1', 'ws:auth'), { type: 'chat', id: 'c1', from: 'me', text: 'hm', ts: 6, byAgent: true, channel: 'ws:auth' });
    expect(signalOf(s, 'ws:auth', 'auth')).toMatchObject({ level: 'needs', need: 'question', unread: 1, tip: 'Your agent asks a question · 1 new message' });
    s = apply(s, view('auth'));
    expect(signalOf(s, 'ws:auth', 'auth')).toMatchObject({ level: 'needs', unread: 0, tip: 'Your agent asks a question' });
  });

  it('archived conversations stay quiet', () => {
    const s = apply(base(), overview, { type: 'chat', id: 'c1', from: 'bob', text: 'hi', ts: 3, byAgent: false, channel: 'ws:old' });
    expect(workspaceSignal(s, api.workspaces[3]!).level).toBe('idle');
  });
});

describe('the Unread section and the Dock', () => {
  const busy = (): AppState =>
    apply(
      base(),
      view('hooks'),
      run('started', 'ws:hooks', 'r2'),
      overview,
      run('done', 'ws:hooks', 'r2'),
      { type: 'chat', id: 'c1', from: 'bob', text: 'a', ts: 9, byAgent: false, channel: 'ws:q' },
      question('q1', 'ws:hero'),
    );

  it('counts one per conversation on the Dock, with other notices and waiting things once each', () => {
    let s = busy();
    expect(dockCount(s)).toBe(3);
    const notice = (id: number, over: Partial<Notice>): Action => ({ type: 'notice_add', notice: { kind: 'done', title: 't', body: '', ...over } as Notice, ts: id }) as Action;
    // A notice about a listed conversation (its run, its question) doesn't add another.
    s = apply(s, notice(1, { channel: 'ws:hooks' }), notice(2, { kind: 'needsYou', tag: 'question', ref: 'q1', channel: 'ws:hero' }));
    expect(dockCount(s)).toBe(3);
    // One elsewhere (the room) does, and so does an approval that holds up nothing listed.
    s = apply(s, notice(3, { channel: 'room' }), { type: 'approval_add', approval: { id: 'a1', kind: 'request', title: 'bob wants…', detail: '' } });
    expect(dockCount(s)).toBe(5);
    // An approval in a listed conversation (and its notice) is that conversation.
    s = apply(s, { type: 'approval_add', approval: { id: 'a2', kind: 'tool', title: 'Bash', detail: '', channel: 'ws:hooks' } }, notice(4, { kind: 'needsYou', tag: 'approval', ref: 'a2' }));
    expect(dockCount(s)).toBe(5);
  });
});

describe('a folded project or group says Claude is working inside it', () => {
  it('for klaud’s own runs, Claude Code sessions in any worktree (also ones made outside klaud) and the main folder', () => {
    expect(projectWorking(base(), api)).toBe(false);
    expect(projectWorking(apply(base(), run('started')), api)).toBe(true);
    // Claude Code running in a worktree, even while another conversation there has news.
    const cc = apply(base(), view('auth'), run('started'), overview, run('done'), { type: 'claude_code', sessions: [session({})] });
    expect(projectTally(cc, api).unread).toBe(1);
    expect(projectWorking(cc, api)).toBe(true);
    expect(projectWorking(apply(base(), { type: 'claude_code', sessions: [session({ workspaceId: 'main' })] }), api)).toBe(true);
    // Not an archived one.
    expect(projectWorking(apply(base(), { type: 'claude_code', sessions: [session({ workspaceId: 'old' })] }), api)).toBe(false);
    expect(groupWorking(cc, [site, api])).toBe(true);
    expect(groupWorking(cc, [site])).toBe(false);
  });
});

describe('the sidebar categories', () => {
  const triage = (channel: string, record: ChatTriage): Action => ({ type: 'triage_set', channel, record });
  const names = (list: readonly { readonly name: string }[]): string[] => list.map((e) => e.name);
  const on = (): AppState => apply(base(), { type: 'prefs', prefs: { chatCategories: true } });

  it('moves a running chat to Working and back to Active when its turn ends', () => {
    let s = apply(on(), overview, run('started'));
    expect(names(categoriesOf(s).working)).toEqual(['add-auth']);
    expect(categoriesOf(s).working[0]!.status).toEqual({ kind: 'working', since: 5 });
    s = apply(s, run('done'));
    expect(names(categoriesOf(s).working)).toEqual([]);
    expect(names(categoriesOf(s).active)).toContain('add-auth');
  });

  it("a question brings a chat to Active with 'Input', from Working and once a snooze ends, first in the list", () => {
    const from = [apply(on(), run('started')), apply(on(), triage('ws:auth', { backAt: 7 }))];
    for (const s of from) {
      const asked = categoriesOf(apply(s, question('q1', 'ws:auth')));
      expect(asked.active[0]!.name).toBe('add-auth');
      expect(statusWords(asked.active[0]!.status, 10)).toBe('Input');
    }
  });

  it("a thread's question, plan or approval shows on its chat's row in the Inbox, and the chat goes back to Working once answered", () => {
    const kid = ws({ id: 'kid', name: 'kid', kind: 'chat', projectId: 'chats', thread: { parent: 'ws:q', parentTitle: 'How do deploys work?', root: 'ws:q', depth: 1, task: 't', startedAt: 1, owed: [] } });
    const s = apply(on(), { type: 'prefs', prefs: { agentThreads: true } }, { type: 'projects', projects: [{ ...chats, workspaces: [...chats.workspaces, kid] }, api, site] }, overview, run('started', 'ws:kid'));
    expect(names(categoriesOf(s).working)).toEqual(['How do deploys work?']);
    const asks: Array<[Action, string]> = [
      [question('q1', 'ws:kid'), 'Input'],
      [question('q1', 'ws:kid', 'plan'), 'Plan'],
      [{ type: 'approval_add', approval: { id: 'q1', kind: 'tool', title: 'Bash', detail: '', channel: 'ws:kid' } }, 'Approval'],
    ];
    for (const [ask, words] of asks) {
      const row = categoriesOf(apply(s, ask)).active.find((e) => e.channel === 'ws:q')!;
      expect(statusWords(row.status, 10)).toBe(words);
    }
    const answered = apply(s, question('q1', 'ws:kid'), { type: 'question_remove', qid: 'q1' });
    expect(names(categoriesOf(answered).working)).toEqual(['How do deploys work?']);
    // The chat's own failing checks say nothing on the row: the thread's question still does.
    const pr = { number: 1, url: 'u', state: 'OPEN' as const, title: 't', draft: false, checks: 'failing' as const };
    const checks = categoriesOf(apply(s, run('done', 'ws:kid'), { type: 'pr', id: 'q', pr }, question('q1', 'ws:kid'))).active.find((e) => e.channel === 'ws:q')!;
    expect(statusWords(checks.status, 10)).toBe('Input');
    // One thread's failing checks don't hide another thread's question.
    const kid2 = ws({ id: 'kid2', name: 'kid2', kind: 'chat', projectId: 'chats', thread: { parent: 'ws:q', parentTitle: 'How do deploys work?', root: 'ws:q', depth: 1, task: 't', startedAt: 1, owed: [] } });
    const two = apply(s, run('done', 'ws:kid'), { type: 'projects', projects: [{ ...chats, workspaces: [...chats.workspaces, kid, kid2] }, api, site] }, { type: 'pr', id: 'kid', pr }, question('q2', 'ws:kid2'));
    const row = categoriesOf(two).active.find((e) => e.channel === 'ws:q')!;
    expect(statusWords(row.status, 10)).toBe('Input');
    expect(row.signal.tip).toContain('“kid2” asks a question');
  });

  it('a snoozed question stays quiet on its row, and so does a new one (BLG-74)', () => {
    let s = apply(on(), question('q1', 'ws:auth'), triage('ws:auth', { snoozed: { at: 1, until: 3_600_001, seen: ['q1'] } }));
    const row = categoriesOf(s).snoozed[0]!;
    expect(row.signal.level).toBe('idle');
    expect(statusWords(row.status, 1)).toBe('1h left');
    s = apply(s, question('q2', 'ws:auth'));
    expect(names(categoriesOf(s).snoozed)).toEqual(['add-auth']);
    expect(categoriesOf(s).snoozed[0]!.signal.level).toBe('idle');
  });

  describe('where a chat that comes to the Inbox goes', () => {
    const waiting = (inboxNewChats?: 'top' | 'bottom'): AppState =>
      apply(on(), ...(inboxNewChats ? [{ type: 'prefs' as const, prefs: { inboxNewChats } }] : []), triage('ws:hero', { lastAt: 100 }), triage('ws:hooks', { lastAt: 200 }), triage('ws:auth', { lastAt: 300 }), triage('ws:q', { lastAt: 400 }));
    const inbox = (s: AppState): string[] => categoriesOf(s).active.map((e) => e.channel);

    it('what needs you stays above the rest, in the same order among themselves', () => {
      const asks = [question('q1', 'ws:hooks'), question('q2', 'ws:q')];
      expect(inbox(apply(waiting('top'), ...asks))).toEqual(['ws:q', 'ws:hooks', 'ws:auth', 'ws:hero']);
      expect(inbox(apply(waiting('bottom'), ...asks))).toEqual(['ws:hooks', 'ws:q', 'ws:hero', 'ws:auth']);
    });
  });

  it('goes to the next Active row after this one, and to none when it was the last', () => {
    const s = apply(on(), overview);
    const order = names(categoriesOf(s).active);
    expect(nextActive(s, `ws:auth`)?.name).toBe(order[order.indexOf('add-auth') + 1] ?? order[order.indexOf('add-auth') - 1]);
    const last = apply(s, triage('ws:q', { settled: { at: 1, why: 'you' } }), triage('ws:hooks', { settled: { at: 1, why: 'you' } }), triage('ws:hero', { settled: { at: 1, why: 'you' } }));
    expect(nextActive(last, 'ws:auth')).toBeUndefined();
  });

  describe('the Dock and the tallies', () => {
    it('adds nothing with the setting off either (Remind Me Later), until its time', () => {
      const later = (s: AppState, until: number): AppState => apply(s, overview, run('done'), triage('ws:auth', { snoozed: { at: 1, until, seen: [] } }));
      const s = later(base(), Date.now() + 3_600_000);
      expect(s.unread['ws:auth']).toBe(1);
      expect(dockCount(s)).toBe(0);
      expect(projectTally(s, api).unread).toBe(0);
      expect(workspaceSignal(s, s.projects.flatMap((p) => p.workspaces).find((w) => w.id === 'auth')!)).toMatchObject({ level: 'idle', unread: 0 });
      // Its time passed (the daemon wakes it within moments): its row shows the news again.
      expect(dockCount(later(base(), Date.now() - 1))).toBe(1);
    });
  });
});
