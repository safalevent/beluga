import { describe, expect, it } from 'vitest';
import { FileServer, RefTable } from '../src/companion/files.js';
import { ChatView, ConvView, DashboardView, type Topic, WorkView, viewSchema } from '../src/companion/protocol.js';
import { type ViewContext, needsYou, sentinelDone, viewOf } from '../src/companion/views.js';
import { NO_SENTINEL, type Sentinel, type SentinelState } from '../src/core/sentinel/model.js';
import { type Action, type DomainState, Store, initialState } from '../src/core/store.js';
import type { Plan } from '../src/core/plans/model.js';
import type { Issue } from '../src/core/board/model.js';

/**
 * What the phone sees of a Mac in a known state: every view checked against its zod schema, and
 * snapshotted so a change to what the phone shows shows up in review (docs/companion.md,
 * "Staying in step"). There is no pure demo-state builder, so the state is built here the way the
 * daemon builds it: by dispatching actions.
 */

const ME = 'me0000000000000000000000000000me';
const BOB = 'bob00000000000000000000000000bob';
const ZOE = 'zoe00000000000000000000000000zoe';
const GROUP = 'c'.repeat(32);
const T0 = 1_760_000_000_000;

function workspace(id: string, name: string, root: string) {
  return { id, projectRoot: root, projectId: 'p1', name, path: `${root}/.worktrees/${id}`, kind: 'worktree', createdAt: T0, external: false };
}

const plan: Plan = {
  id: 'pl_auth',
  defaultProject: 'p1',
  perRepo: true,
  home: 'ws:w1',
  status: 'draft',
  draft: {
    title: 'Add auth',
    goal: 'Protect the payment routes',
    milestones: [{ id: 'm1', title: 'Sessions', criteria: ['Logged-out users get 401'], tasks: [{ id: 't1', title: 'requireUser middleware', project: 'p1', acceptance: ['tests pass'], blockedBy: [] }] }],
  },
  draftRev: 3,
  autonomy: 'gated',
  maxParallel: 2,
  testsAt: 'milestone',
  paused: false,
  runs: {},
  activity: [],
  createdAt: T0,
  updatedAt: T0 + 50,
} as unknown as Plan;

function issue(id: string, key: string, title: string, status: Issue['status'], extra: Partial<Issue> = {}): Issue {
  const by = { kind: 'person' as const, id: ME, name: 'kayra' };
  return {
    id,
    key,
    number: Number(key.split('-')[1]),
    projectId: 'p1',
    title,
    status,
    priority: 'medium',
    labels: [],
    blockedBy: [],
    related: [],
    rank: Number(key.split('-')[1]),
    brief: {
      goal: 'Only signed-in users pay:\n\n```ts\nrequireUser()\n```',
      acceptance: '- [x] Logged-out users get 401\n- [ ] The e2e passes — deferred: suites run at the end\n- [ ] Docs updated',
    },
    revisions: [],
    worktrees: [],
    proof: [],
    activity: [
      { id: `${id}-a1`, at: T0 + 1, by, kind: 'created', text: 'created this' },
      { id: `${id}-a2`, at: T0 + 2, by: { kind: 'claude', owner: ME, ownerName: 'kayra' }, kind: 'comment', text: 'commented', body: 'Done, see:\n```ts\nx()\n```' },
    ],
    createdAt: T0,
    updatedAt: T0 + 2,
    createdBy: by,
    origin: 'manual',
    ...extra,
  };
}

const sentinel = (id: string, name: string, extra: Partial<Sentinel> = {}): Sentinel => ({
  id,
  name,
  icon: 'calendar',
  projectId: 'p1',
  trigger: { kind: 'schedule', every: 'day', at: '07:00', missed: 'catch-up' },
  steps: [],
  access: 'look',
  limits: { minutes: 30, pauseAfter: 3 },
  notify: 'both',
  paused: false,
  failures: 0,
  createdAt: T0,
  updatedAt: T0,
  ...extra,
});

/** Sentinel (docs/sentinel.md): a morning brief that ran, and a fix waiting for your Merge. */
const SENTINELS: SentinelState = {
  ...NO_SENTINEL,
  enabled: true,
  items: [
    sentinel('sn_brief', 'Morning brief', { steps: [{ id: 's1', kind: 'claude', name: 'Read what changed', where: 'project', prompt: 'Write my brief' }, { id: 's2', kind: 'notify', name: 'Tell me', phone: true }] }),
    sentinel('sn_fix', 'Fix what broke', {
      icon: 'wrench',
      access: 'ship',
      trigger: { kind: 'manual' },
      steps: [
        { id: 'f1', kind: 'claude', name: 'Find and fix it', where: 'worktree', prompt: 'Fix it' },
        { id: 'f2', kind: 'pr', name: 'Open a pull request' },
        { id: 'f3', kind: 'merge', name: 'Merge if acceptable', require: { checks: true, approval: true }, method: 'squash' },
      ],
    }),
  ],
  runs: [
    { id: 'run_b1', sentinelId: 'sn_brief', by: 'schedule', trigger: { kind: 'schedule', summary: 'Every day at 7:00' }, state: 'done', startedAt: T0 + 50, endedAt: T0 + 60, headline: '3 commits landed, CI is **green**', steps: [{ id: 's1', state: 'done' }, { id: 's2', state: 'done' }], tasks: [], report: '/Users/k/.beluga/sentinel/runs/run_b1/report.md' },
    {
      id: 'run_f1',
      sentinelId: 'sn_fix',
      by: 'event',
      trigger: { kind: 'manual', summary: 'CI failed on main' },
      state: 'needs-you',
      startedAt: T0 + 70,
      headline: 'Merge the fix for #48?',
      steps: [{ id: 'f1', state: 'done' }, { id: 'f2', state: 'done' }, { id: 'f3', state: 'running', startedAt: T0 + 75, why: 'Checks passed · Claude’s review: ship, a two-line fix with a test' }],
      pr: { number: 53, url: 'https://github.com/acme/landing/pull/53' },
      tasks: [],
    },
  ],
  live: { run_f1: { stepId: 'f3', state: 'needs-you' } },
  nextAt: { sn_brief: T0 + 86_400_000 },
  // Numbers (§10): the brief keeps open issues; a deleted sentinel's tile says gone.
  metrics: {
    sn_brief: {
      issues: { sentinelId: 'sn_brief', name: 'issues', label: 'Open issues', unit: 'count', better: 'down', kind: 'number', points: [{ at: T0 - 7 * 86_400_000, value: 14, runId: 'run_b0' }, { at: T0 - 86_400_000, value: 12, runId: 'run_b0' }, { at: T0 + 60, value: 9, runId: 'run_b1' }] },
      revenue: { sentinelId: 'sn_brief', name: 'revenue', label: 'Revenue', unit: 'currency:USD', better: 'up', kind: 'number', points: [{ at: T0 + 60, value: 3400, runId: 'run_b1' }] },
      jobs: { sentinelId: 'sn_brief', name: 'jobs', label: 'Last jobs', unit: 'count', better: 'none', kind: 'rows', points: [{ at: T0 + 60, value: 2, runId: 'run_b1' }], rows: [{ who: 'lena', job: 'deploy' }, { who: 'bob', job: 'tests' }], columns: ['who', 'job'], rowsAt: T0 + 60 },
    },
  },
  dashboards: [
    {
      id: 'db_rev',
      name: 'Revenue',
      compare: 'previous',
      tiles: [
        { id: 't1', kind: 'number', width: 1, metric: { sentinelId: 'sn_brief', metric: 'issues' }, compare: 'week' },
        { id: 't2', kind: 'number', width: 1, metric: { sentinelId: 'sn_brief', metric: 'revenue' } },
        { id: 't3', kind: 'series', width: 3, chart: 'line', metrics: [{ sentinelId: 'sn_brief', metric: 'issues' }] },
        { id: 't4', kind: 'table', width: 3, metric: { sentinelId: 'sn_brief', metric: 'jobs' } },
        { id: 't5', kind: 'text', width: 2, sentinelId: 'sn_brief', text: 'headline' },
        { id: 't6', kind: 'number', width: 1, metric: { sentinelId: 'sn_gone', metric: 'x' } },
        { id: 't7', kind: 'divider', width: 3, title: 'Money' },
      ],
      createdAt: T0,
      updatedAt: T0,
    },
  ],
  refreshing: { db_rev: { done: 1, total: 2, sentinelId: 'sn_brief' } },
};

function demoState(): DomainState {
  const store = new Store(initialState('kayra’s room'));
  const run = (a: Action): void => store.dispatch(a);
  run({ type: 'identity', selfId: ME, isHost: true, home: '/Users/k' });
  run({ type: 'welcome', self: { peerId: ME, name: 'kayra', shares: [], agent: true, usage: { plan: 'max', fiveHour: { pct: 12, resetsAt: T0 + 3_600_000 }, week: { pct: 38 }, updatedAt: T0 } } });
  run({ type: 'projects', projects: [{ id: 'p1', name: 'landing', root: '/Users/k/landing', base: 'main', workspaces: [{ ...workspace('p1:main', 'landing', '/Users/k/landing'), kind: 'main', path: '/Users/k/landing', askOnly: true }, workspace('w1', 'auth', '/Users/k/landing'), workspace('w2', 'tests', '/Users/k/landing')] }] as never });
  // Your Mac (BLG-47): you asked for a screenshot and a worktree; its answer names what it started.
  run({ type: 'chat', id: 'ca1', from: ME, text: 'Take a screenshot and start a worktree in landing for the login bug', ts: T0 + 7, byAgent: false, channel: 'mac:assistant' });
  run({ type: 'agent_event', owner: ME, requestId: 'ra1', requester: ME, event: 'started', text: '', ts: T0 + 8, channel: 'mac:assistant', itemId: 'i-ra1' });
  run({ type: 'agent_event', owner: ME, requestId: 'ra1', requester: ME, event: 'tool', text: 'mcp__beluga_mac__screenshot', ts: T0 + 8, channel: 'mac:assistant', itemId: 'i-ra1' });
  run({ type: 'agent_event', owner: ME, requestId: 'ra1', requester: ME, event: 'done', text: 'Here’s your screen. I started `worktree:w1` for the login bug.', ts: T0 + 9, channel: 'mac:assistant', itemId: 'i-ra1' });
  // ws:w1: you asked, Claude answered with code in it.
  run({ type: 'chat', id: 'c1', from: ME, text: 'How do we protect the payment routes?', ts: T0 + 1, byAgent: false, channel: 'ws:w1' });
  const ev = (event: Extract<Action, { type: 'agent_event' }>['event'], text: string, ts: number, channel: string, requestId: string): void =>
    run({ type: 'agent_event', owner: ME, requestId, requester: ME, event, text, ts, channel, itemId: `i-${requestId}` });
  ev('started', '', T0 + 2, 'ws:w1', 'r1');
  ev('tool', 'Read src/server.ts', T0 + 3, 'ws:w1', 'r1');
  ev('tool', 'Edit src/auth.ts', T0 + 4, 'ws:w1', 'r1');
  ev('text', 'Add a middleware:\n\n```ts\nexport function requireUser() {}\n```\n\nThen protect `/api/payments`.', T0 + 5, 'ws:w1', 'r1');
  ev('done', '', T0 + 6, 'ws:w1', 'r1');
  // ws:w2: Claude is running the tests, with a sub-agent at work.
  ev('started', '', T0 + 10, 'ws:w2', 'r2');
  ev('sub', JSON.stringify({ id: 'sa1', phase: 'start', title: 'Check the webhooks' }), T0 + 11, 'ws:w2', 'r2');
  ev('sub', JSON.stringify({ id: 'sa1', phase: 'step', step: 'Grep "retry"' }), T0 + 12, 'ws:w2', 'r2');
  ev('tool', 'Bash npm test -- --run', T0 + 13, 'ws:w2', 'r2');
  ev('progress', '137/215', T0 + 14, 'ws:w2', 'r2');
  // A message of yours waits its turn behind that run.
  ev('queued', 'Then update the **docs**', T0 + 16, 'ws:w2', 'r3');
  // Claude Code watches w2's session: its sub-agent's live step, and a helper that sub-agent started.
  run({
    type: 'claude_code',
    sessions: [
      {
        id: 'ccs1',
        title: 'tests',
        cwd: '/Users/k/landing/.worktrees/w2',
        projectId: 'p1',
        workspaceId: 'w2',
        status: 'working',
        lastAt: T0 + 14,
        steps: 5,
        own: true,
        agents: [
          { id: 'ag1', toolUseId: 'sa1', description: 'Check the webhooks', type: 'general-purpose', background: false, status: 'running', startedAt: T0 + 11, lastAt: T0 + 13, step: 'Reading src/hooks/retry-queue.ts', steps: 4 },
          { id: 'ag2', description: 'Look at the retry queue', type: 'Explore', background: false, status: 'running', startedAt: T0 + 12, lastAt: T0 + 13, step: 'Running npx vitest run tests/retry.test.ts', steps: 2, parentAgentId: 'ag1' },
        ],
      },
    ],
  });
  // The board: tasks in two states, one with a worktree, a brief and a comment.
  run({ type: 'board_init', state: { enabled: true, autoTasks: false, projects: { p1: { prefix: 'LND', next: 3 } }, issues: [issue('i1', 'LND-1', 'Protect the payment routes', 'in_review', { worktrees: ['w1'] }), issue('i2', 'LND-2', 'Retry failed webhooks', 'todo', { priority: 'high', assignee: { kind: 'person', id: ME, name: 'kayra' } })] } });
  // What waits for you.
  run({ type: 'approval_add', approval: { id: 'ap1', kind: 'tool', title: 'Run rm -rf dist?', detail: 'Bash rm -rf dist', askedAt: T0 + 15, timeoutMs: 60_000, channel: 'ws:w2' } });
  run({
    type: 'question_add',
    question: { qid: 'q1', requestId: 'r1', owner: ME, channel: 'ws:w1', picked: {}, question: { kind: 'question', questions: [{ question: 'Which session store?', header: 'Store', options: [{ label: 'Redis', description: 'fast' }, { label: 'Postgres', description: 'already there' }], multiSelect: false }] } },
  });
  run({
    type: 'gw_init',
    state: {
      enabled: true,
      note: '',
      rules: [],
      capabilities: initialState('x').gateway.capabilities,
      cards: { [BOB]: { trust: 'trusted', offers: ['screen', 'shell'], projects: [], claude: true, at: T0 } },
      tasks: [
        { id: 't_confirm000001', direction: 'sent', peerId: BOB, peerName: 'bob', kind: 'ask', ask: 'Can you review the landing page?', needs: [], by: 'agent', conversation: 'ws:w1', state: 'confirm', steps: [], createdAt: T0 + 20, updatedAt: T0 + 20 },
        {
          id: 't_screen000001',
          direction: 'sent',
          peerId: BOB,
          peerName: 'bob',
          kind: 'ask',
          ask: 'Take a screenshot of your desktop',
          summary: 'take a screenshot of your desktop',
          needs: ['screen'],
          by: 'person',
          state: 'done',
          steps: ['mcp__beluga__screenshot'],
          result: { status: 'done', summary: 'Here it is.', files: [{ name: 'desktop.png', size: 4096, path: '/Users/k/.beluga/tasks/files/t_screen000001/desktop.png', image: true }], log: [] },
          createdAt: T0 + 22,
          updatedAt: T0 + 24,
          startedAt: T0 + 23,
          endedAt: T0 + 24,
        },
        { id: 't_request00001', direction: 'received', peerId: BOB, peerName: 'bob', kind: 'run', ask: 'Run the e2e suite', summary: 'run the e2e suite', needs: ['shell'], by: 'person', state: 'awaiting_approval', steps: [], createdAt: T0 + 21, updatedAt: T0 + 21 },
      ],
    },
  });
  run({
    type: 'question_add',
    question: {
      qid: 'q2',
      requestId: 'r2',
      owner: ME,
      channel: 'ws:w2',
      picked: { 'Which browsers?': 'Chrome' },
      question: {
        kind: 'question',
        questions: [
          { question: 'Which browsers?', header: 'Browsers', options: [{ label: 'Chrome', description: '' }], multiSelect: false },
          { question: 'Which checks?', header: 'Checks', options: [{ label: 'Lint', description: '' }, { label: 'Types', description: '' }], multiSelect: true },
        ],
      },
    },
  });
  run({ type: 'plan_put', plan });
  // Someone at the door with a link, and someone asking to join a channel you run.
  run({ type: 'knock', knock: { peerId: ZOE, linkId: 'l1', ts: T0 + 41 }, show: true });
  // Friends and chats.
  const presence = { state: 'online' as const };
  run({
    type: 'net_summary',
    summary: {
      enabled: true,
      self: { peerId: ME, name: 'kayra', address: 'a'.repeat(64), presence, appearOffline: false } as never,
      friends: [{ peerId: BOB, name: 'bob', online: true, presence: { state: 'away', note: 'lunch' }, addedAt: T0, unread: 2, last: { id: 'm1abcdefgh', conversation: `dm:${BOB}`, from: BOB, name: 'bob', text: 'see\n```js\nx()\n```\nhere', ts: T0 + 30, mine: false } }],
      groups: [{ id: GROUP, name: 'team', members: [], admin: true, active: true, unread: 0, requests: [{ peerId: ZOE, name: 'zoe', ts: T0 + 42 }], createdAt: T0 }],
      invitations: [],
      pendingJoins: [],
    },
  });
  run({ type: 'net_message', message: { id: 'm1abcdefgh', conversation: `dm:${BOB}`, from: BOB, name: 'bob', text: 'see\n```js\nx()\n```\nhere', ts: T0 + 30, mine: false } });
  run({ type: 'net_message', message: { id: 'm2abcdefgh', conversation: `dm:${BOB}`, from: ME, name: 'kayra', text: 'on it', ts: T0 + 31, mine: true } });
  run({ type: 'sentinel_init', state: SENTINELS });
  return store.getState();
}

function context(): ViewContext {
  let n = 0;
  const refs = new RefTable(() => `ref${String(n++).padStart(5, '0')}`);
  return {
    refs,
    mac: { name: 'Kayra’s Mac', version: '0.6.2' },
    icons: (id) => (id === 'p1' ? ICON : undefined),
    outputs: (channel) =>
      channel === 'mac:assistant'
        ? [{ path: '/Users/k/.beluga/assistant/work/.beluga/scratch/screens/screen-1.png', size: 4096, ts: T0 + 8, cwd: '/Users/k/.beluga/assistant/work' }]
        : channel === 'ws:w2'
        ? [
            { path: '/Users/k/landing/.worktrees/w2/.beluga/scratch/shot.png', size: 2048, ts: T0 + 12, by: 'sa1', cwd: '/Users/k/landing/.worktrees/w2' },
            { path: '/Users/k/landing/.worktrees/w2/test-results/run.log', size: 300, ts: T0 + 13, cwd: '/Users/k/landing/.worktrees/w2' },
            // Source code never becomes an output.
            { path: '/Users/k/landing/.worktrees/w2/src/app.ts', size: 30, ts: T0 + 13, cwd: '/Users/k/landing/.worktrees/w2' },
          ]
        : [],
  };
}

const ICON = 'abcdef0123456789abcdef01';
const TOPICS: Topic[] = ['home', 'work', 'plans', 'chats', 'people', 'tasks', 'conv:mac:assistant', 'conv:ws:w1', 'conv:ws:w2', 'plan:pl_auth', `chat:dm:${BOB}`, 'task:i1', 'sentinels', 'sentinel:sn_fix', 'dashboard:db_rev', 'widgets'];

describe('the views of a known Mac', () => {
  const state = demoState();
  const ctx = context();

  it('match their schemas', () => {
    for (const topic of TOPICS) {
      const view = viewOf(state, ctx, topic);
      const parsed = viewSchema(topic).safeParse(view);
      expect(parsed.success ? 'ok' : `${topic}: ${JSON.stringify(parsed.error.issues.slice(0, 3))}`).toBe('ok');
    }
  });

  it('its models are its own subscription’s, with nothing that says which one that is', () => {
    const on = { ...state, prefs: { ...state.prefs, subscriptions: { claude: { extra: [{ id: 'sub-aaaaaaaa', name: 'Secret Client' }] } } }, projects: state.projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => (w.id === 'w1' ? { ...w, subscription: 'claude:sub-aaaaaaaa' } : w)) })), subscriptionState: { 'claude:sub-aaaaaaaa': { email: 'maya@example.com', usage: { plan: 'Max 20x', updatedAt: 1 }, models: [{ value: '', label: 'Only Theirs', description: '' }] } } };
    const view = ConvView.parse(viewOf(on, ctx, 'conv:ws:w1'));
    expect(view.agent?.groups[0]?.models.map((m) => m.label)).toEqual(['Only Theirs']);
    expect(JSON.stringify([view, viewOf(on, ctx, 'home')])).not.toMatch(/Secret Client|sub-aaaaaaaa|Max 20x|maya@example/);
  });

  it('BLG-840: commits a worktree’s open PR doesn’t have show on the phone as on the Mac, and its band offers no merge without them', () => {
    const behind = {
      ...state,
      projects: state.projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => (w.id === 'w1' ? { ...w, branch: 'beluga/auth', status: { changed: 0, ahead: 11, behind: 0, unpushed: 3 } } : w)) })),
      prs: { ...state.prs, w1: { number: 398, url: 'https://github.com/o/r/pull/398', state: 'OPEN', title: 'Auth', draft: false, checks: 'passing' } },
    } as DomainState;
    const rows = WorkView.parse(viewOf(behind, ctx, 'work')).projects.flatMap((p) => p.conversations);
    expect(rows.find((c) => c.topic === 'conv:ws:w1')?.notOnPr).toEqual({ count: 3, pr: 398 });
    expect(rows.find((c) => c.topic === 'conv:ws:w2')?.notOnPr).toBeUndefined();
    const band = ConvView.parse(viewOf(behind, ctx, 'conv:ws:w1')).branch!;
    expect([band.kind, band.label, band.pr?.number]).toEqual(['not_pushed', '3 commits not on PR', 398]);
    expect(band.next).toMatchObject({ id: 'push', label: 'Push 3 Commits to PR #398' });
    expect(band.steps?.map((s) => s.id)).toEqual(['push', 'merge_auto', 'open_pr']);
    // Pushed: no chip, and Squash and Merge is back.
    const pushed = { ...behind, projects: behind.projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => (w.id === 'w1' ? { ...w, status: { changed: 0, ahead: 11, behind: 0 } } : w)) })) } as DomainState;
    expect(WorkView.parse(viewOf(pushed, ctx, 'work')).projects.flatMap((p) => p.conversations).find((c) => c.topic === 'conv:ws:w1')?.notOnPr).toBeUndefined();
    expect(ConvView.parse(viewOf(pushed, ctx, 'conv:ws:w1')).branch?.next?.id).toBe('merge_pr');
  });

  it('a chat whose worktrees are all in another project is listed there once, as on the Mac', () => {
    const chat = { ...workspace('c1', 'Dictation', '/Users/k/landing'), kind: 'chat', worktrees: ['x1'] };
    const wt = { ...workspace('x1', 'app', '/Users/k/app'), projectId: 'p2', chat: 'c1' };
    const with2 = { ...state, projects: [{ ...state.projects[0]!, workspaces: [...state.projects[0]!.workspaces, chat] }, { id: 'p2', name: 'app', root: '/Users/k/app', base: 'main', workspaces: [wt] }] } as unknown as DomainState;
    const rows = WorkView.parse(viewOf(with2, ctx, 'work')).projects.flatMap((p) => p.conversations.filter((c) => c.topic === 'conv:ws:c1').map((c) => [p.id, c.project, c.worktreeOf]));
    expect(rows).toEqual([['p2', 'app', undefined]]);
  });

  it('on a factory, a member’s phone shows their own messages as theirs and another member’s by name', () => {
    const store = new Store(state);
    for (const by of [{ id: 'mia', name: 'Mia' }, { id: 'theo', name: 'Theo' }]) store.dispatch({ type: 'chat', id: `by-${by.id}`, from: ME, text: 'hi', ts: T0 + 60, byAgent: false, channel: 'ws:w1', by });
    const turns = ConvView.parse(viewOf(store.getState(), { ...ctx, member: 'mia' }, 'conv:ws:w1')).turns;
    expect(turns.filter((t) => t.id.startsWith('by-')).map((t) => [t.who, t.name])).toEqual([['you', 'Mia'], ['friend', 'Theo']]);
  });

  it('a friend’s Claude answering you offers to do it on their Mac; answering someone else, it doesn’t', () => {
    const conv = `dm:${BOB}`;
    const answer = (id: string, asked: string) => ({ id, conversation: conv, from: BOB, name: 'bob', text: 'I can do that as a request.', ts: T0 + 40, mine: false, claude: { for: asked, request: { ask: 'Send me your wallpaper', needs: ['files' as const] } } });
    const list = state.network.messages[conv] ?? [];
    const withAnswers = { ...state, network: { ...state.network, messages: { ...state.network.messages, [conv]: [...list, answer('m3abcdefgh', 'm2abcdefgh'), answer('m4abcdefgh', 'm1abcdefgh')] } } };
    const chat = ChatView.parse(viewOf(withAnswers, ctx, `chat:dm:${BOB}`));
    expect(chat.messages.map((m) => m.offer)).toEqual([undefined, undefined, { to: BOB, ask: 'Send me your wallpaper', needs: ['files'] }, undefined]);
    // Your Mac sent it already (BLG-353): the phone doesn't offer it again.
    const sent = { id: 't_fromanswer01', direction: 'sent' as const, peerId: BOB, peerName: 'bob', kind: 'ask' as const, ask: 'Send me your wallpaper', needs: ['files' as const], by: 'person' as const, answer: 'm3abcdefgh', state: 'sent' as const, steps: [], createdAt: T0 + 41, updatedAt: T0 + 41 };
    const after = ChatView.parse(viewOf({ ...withAnswers, gateway: { ...withAnswers.gateway, tasks: [...withAnswers.gateway.tasks, sent] } }, ctx, `chat:dm:${BOB}`));
    expect(after.messages.map((m) => m.offer)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('dashboard: a typed table’s documents go as refs the phone streams, never a path; each column’s key, max and button (BLG-386)', async () => {
    const typed = { ...SENTINELS, metrics: { sn_brief: { ...SENTINELS.metrics!.sn_brief!, jobs: { ...SENTINELS.metrics!.sn_brief!.jobs!, rows: [{ who: 'lena@x.com', job: 'deploy', log: 'deploy.html', done: 40 }, { who: 'bob', job: 'tests', log: null, done: 100 }], columns: ['who', 'job', 'log', 'done'], columnTypes: [{ key: 'who', type: 'person' as const }, { key: 'log', type: 'html' as const, button: 'Open log' }, { key: 'done', type: 'progress' as const, max: 100, label: 'Done' }] } } } };
    const refs = new RefTable(() => 'docref0001');
    const docCtx: ViewContext = { ...ctx, refs };
    const d = DashboardView.parse(viewOf({ ...state, sentinel: typed }, docCtx, 'dashboard:db_rev'));
    const t = d.tiles.find((x) => x.kind === 'table')!.table!;
    expect(t.columns).toEqual(['who', 'job', 'log', 'Done']);
    expect(t.keys).toEqual(['who', 'job', 'log', 'done']);
    expect(t.metric).toEqual({ sentinelId: 'sn_brief', name: 'jobs' });
    expect(t.typed).toEqual([
      { col: 0, key: 'who', kind: 'person', values: ['lena@x.com', 'bob'] },
      { col: 2, key: 'log', kind: 'html', values: ['deploy.html', null], docs: [{ ref: 'out:docref0001', name: 'deploy.html', mime: 'text/html' }, null], button: 'Open log' },
      { col: 3, key: 'done', kind: 'progress', values: [null, null], max: 100 },
    ]);
    // The ref names the cell; the bytes come from Sentinel when the phone asks, text redacted.
    const files = new FileServer({ refs, thumbsDir: '/tmp/none', documents: async (doc) => (expect(doc).toEqual({ sentinelId: 'sn_brief', metric: 'jobs', column: 'log', value: 'deploy.html' }), { name: 'deploy.html', mime: 'text/html', bytes: new TextEncoder().encode('<p>token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789</p>') }) });
    const piece = await files.piece('out:docref0001', 'text', 0);
    expect(piece).toMatchObject({ off: 0, eof: true, mime: 'text/html' });
    expect(Buffer.from(piece.b64, 'base64').toString()).not.toContain('sk-ant-api03');
    await expect(files.piece('out:docref0001', 'full', 0)).rejects.toThrow(/redacted/);
    await expect(new FileServer({ refs, thumbsDir: '/tmp/none' }).piece('out:docref0001', 'text', 0)).rejects.toThrow('Documents open on the Mac');
    expect(JSON.stringify(d)).not.toMatch(/\/Users\//);
  });

  it('sentinel: a run that ended where the sentinel notifies the phone is told once', () => {
    const going = { ...SENTINELS, runs: [...SENTINELS.runs, { id: 'run_b2', sentinelId: 'sn_brief', by: 'you' as const, trigger: { kind: 'manual' as const, summary: 'You pressed Run' }, state: 'running' as const, startedAt: T0 + 90, headline: '', steps: [], tasks: [] }] };
    const before = { ...state, sentinel: going };
    const after = { ...state, sentinel: { ...going, runs: going.runs.map((r) => (r.id === 'run_b2' ? { ...r, state: 'done' as const, endedAt: T0 + 99, headline: 'Quiet day' } : r)) } };
    expect(sentinelDone(before, after)).toEqual([{ title: 'Morning brief', body: 'Quiet day', topic: 'sentinel:sn_brief', run: 'run_b2' }]);
    // Already ended before: nothing new; a sentinel that tells only the Mac: nothing for the phone.
    expect(sentinelDone(after, after)).toEqual([]);
    const macOnly = (st: DomainState): DomainState => ({ ...st, sentinel: { ...st.sentinel, items: st.sentinel.items.map((i) => ({ ...i, notify: 'mac' as const, steps: [] })) } });
    expect(sentinelDone(macOnly(before), macOnly(after))).toEqual([]);
  });

  it('every needs-you action is a call the phone may make', async () => {
    const { phoneMay } = await import('../src/companion/coverage.js');
    expect(needsYou(state).flatMap((n) => [...n.actions.map((a) => a.method), ...(n.answer ? [n.answer.method] : [])]).filter((m) => !phoneMay(m))).toEqual([]);
    // Nothing waits without a way to answer it from the phone.
    expect(needsYou(state).filter((n) => !n.actions.length && !n.answer)).toEqual([]);
  });
});
