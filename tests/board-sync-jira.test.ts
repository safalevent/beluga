import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import type { Actor } from '../src/core/board/model.js';
import { adfToMarkdown, markdownToAdf } from '../src/core/board/sync/adf.js';
import { briefToMarkdown } from '../src/core/board/sync/fields.js';
import { JiraProvider, jiraTime, priorityFromJira, statusFromJira, transitionFor } from '../src/core/board/sync/jira.js';
import type { FetchLike } from '../src/core/board/sync/provider.js';
import { TaskSync } from '../src/core/board/sync/sync.js';
import { jiraKey, jiraKeyProblem, jiraProblem, jiraSite, parseJiraKey } from '../src/shared/tracker-keys.js';
import { Store, initialState } from '../src/core/store.js';
import type { Project } from '../src/workspaces/types.js';

/** Two-way sync with Jira Cloud (BLG-1059): the key's three parts, its documents, its workflow, and a fake Jira end to end. */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' };
const TOKEN = `ATATT3xFfGF0${'a'.repeat(160)}=1A2B3C4D`;
const KEY = jiraKey({ site: 'acme', email: 'kay@acme.com', token: TOKEN });

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly auth: string;
}

interface RawIssue {
  id: string;
  key: string;
  fields: Record<string, unknown>;
}

const STATUSES = {
  todo: { id: '1', name: 'To Do', statusCategory: { key: 'new' } },
  doing: { id: '2', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
  review: { id: '3', name: 'In Review', statusCategory: { key: 'indeterminate' } },
  done: { id: '4', name: 'Done', statusCategory: { key: 'done' } },
};

/** Jira Cloud in memory: one project (PLAT), its issues, transitions to every status, and what was asked of it. */
function fakeJira(opts: { refusePriority?: boolean; status?: number } = {}) {
  const sent: Sent[] = [];
  const issues = new Map<string, RawIssue>();
  let n = 0;
  let clock = Date.parse('2026-11-29T10:00:00.000Z');
  const stamp = (): string => new Date((clock += 60_000)).toISOString().replace('Z', '+0000');
  const add = (fields: Record<string, unknown>): RawIssue => {
    const id = String(10000 + ++n);
    const issue: RawIssue = { id, key: `PLAT-${n}`, fields: { status: STATUSES.todo, priority: { name: 'Medium' }, labels: [], issuetype: { hierarchyLevel: 0 }, ...fields, updated: stamp() } };
    issues.set(id, issue);
    return issue;
  };
  const reply = (status: number, data?: unknown) => ({ status, headers: { get: () => null }, json: async () => data });
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname;
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    sent.push({ method: init.method, path: `${path}${u.search}`, body, auth: init.headers.authorization ?? '' });
    if (opts.status) return reply(opts.status, { errorMessages: [`secret ${TOKEN}`] });
    if (path === '/rest/api/3/myself') return reply(200, { accountId: 'me' });
    if (path === '/rest/api/3/project/search') return reply(200, { values: [{ id: '10100', key: 'PLAT', name: 'Platform' }], isLast: true });
    if (path === '/rest/api/3/search/jql') return reply(200, { issues: [...issues.values()], isLast: true });
    if (path.endsWith('/issuetypes')) return reply(200, { issueTypes: [{ id: 't-epic', name: 'Epic', hierarchyLevel: 1 }, { id: 't-task', name: 'Task', hierarchyLevel: 0 }, { id: 't-sub', name: 'Subtask', subtask: true, hierarchyLevel: -1 }] });
    if (path === '/rest/api/3/issue' && init.method === 'POST') {
      const fields = (body!.fields ?? {}) as Record<string, unknown>;
      if (opts.refusePriority && 'priority' in fields) return reply(400, { errors: { priority: 'Field cannot be set.' } });
      const made = add({ ...fields, priority: fields.priority ?? { name: 'Medium' } });
      return reply(201, { id: made.id, key: made.key });
    }
    const one = /^\/rest\/api\/3\/issue\/(\d+)(\/transitions)?$/.exec(path);
    const issue = one ? issues.get(one[1]!) : undefined;
    if (one && !issue) return reply(404, {});
    if (issue && one![2] && init.method === 'GET') return reply(200, { transitions: Object.values(STATUSES).map((s) => ({ id: `go-${s.id}`, name: s.name, to: s })) });
    if (issue && one![2] && init.method === 'POST') {
      const to = Object.values(STATUSES).find((s) => `go-${s.id}` === (body!.transition as { id: string }).id)!;
      issue.fields = { ...issue.fields, status: to, updated: stamp() };
      return reply(204);
    }
    if (issue && init.method === 'PUT') {
      issue.fields = { ...issue.fields, ...(body!.fields as Record<string, unknown>), updated: stamp() };
      return reply(204);
    }
    if (issue) return reply(200, issue);
    return reply(404, {});
  };
  return { fetch, sent, issues, add, edit: (id: string, fields: Record<string, unknown>) => void (issues.get(id)!.fields = { ...issues.get(id)!.fields, ...fields, updated: stamp() }) };
}

const noSleep = async (): Promise<void> => undefined;

describe('Jira keys', () => {
  it('takes a site however it’s typed, and keeps site, email and token as one key', () => {
    expect(jiraSite('acme')).toBe('https://acme.atlassian.net');
    expect(jiraSite('https://Acme.atlassian.net/jira/software/projects')).toBe('https://acme.atlassian.net');
    expect(jiraSite('not a site')).toBeUndefined();
    expect(parseJiraKey(KEY)).toEqual({ site: 'https://acme.atlassian.net', email: 'kay@acme.com', token: TOKEN });
    expect(jiraKeyProblem(KEY)).toBeUndefined();
    expect(jiraProblem({ site: 'acme', email: 'nope', token: TOKEN })).toMatch(/email/);
    expect(jiraProblem({ site: 'acme', email: 'kay@acme.com', token: 'short' })).toMatch(/whole token/);
    expect(jiraKeyProblem('just one line')).toBeDefined();
  });
});

describe('Jira descriptions', () => {
  it('a brief goes as a document with headings and action items, and reads back the same', () => {
    const md = briefToMarkdown({ goal: 'Stop **abuse** of the `public` API. See [the doc](https://acme.dev/limits).', acceptance: '- [ ] 429 after 100 calls\n- [x] Per key', context: '1. One\n2. Two\n\n- bullet' });
    const doc = markdownToAdf(md);
    expect(doc.content.map((n) => n.type)).toEqual(['paragraph', 'heading', 'orderedList', 'bulletList', 'heading', 'taskList']);
    expect(doc.content[5]!.content!.map((i) => i.attrs?.state)).toEqual(['TODO', 'DONE']);
    expect(adfToMarkdown(doc)).toBe(md);
  });
});

describe('Jira statuses and priorities', () => {
  it('maps by category, then name', () => {
    expect(statusFromJira(STATUSES.todo)).toBe('todo');
    expect(statusFromJira({ name: 'Backlog', statusCategory: { key: 'new' } })).toBe('backlog');
    expect(statusFromJira(STATUSES.doing)).toBe('in_progress');
    expect(statusFromJira(STATUSES.review)).toBe('in_review');
    expect(statusFromJira(STATUSES.done)).toBe('done');
    expect(statusFromJira({ name: "Won't Do", statusCategory: { key: 'done' } })).toBe('canceled');
    expect(priorityFromJira('Highest')).toBe('urgent');
    expect(priorityFromJira('Major')).toBe('high');
    expect(priorityFromJira(undefined)).toBe('none');
    expect(jiraTime('2026-11-29T10:00:00.000+0100')).toBe(Date.parse('2026-11-29T09:00:00.000Z'));
  });

  it('picks the transition landing on the status, else one in its category', () => {
    const ts = Object.values(STATUSES).map((s) => ({ id: `go-${s.id}`, to: s }));
    expect(transitionFor(ts, 'in_review')?.id).toBe('go-3');
    expect(transitionFor(ts, 'canceled')?.id).toBe('go-4');
    expect(transitionFor(ts.slice(0, 1), 'done')).toBeUndefined();
  });
});

describe('the Jira provider', () => {
  it('sends the email and token only as Basic auth, and lists the projects', async () => {
    const jira = fakeJira();
    const r = await new JiraProvider(KEY, { fetch: jira.fetch, sleep: noSleep }).teams();
    expect(r).toEqual({ workspace: 'acme.atlassian.net', teams: [{ id: '10100', key: 'PLAT', name: 'Platform' }] });
    const basic = `Basic ${Buffer.from(`kay@acme.com:${TOKEN}`).toString('base64')}`;
    expect(jira.sent.every((s) => s.auth === basic)).toBe(true);
    expect(JSON.stringify(jira.sent.map((s) => [s.path, s.body]))).not.toContain(TOKEN);
  });

  it('says what went wrong in its own words, never Jira’s', async () => {
    const err = await new JiraProvider(KEY, { fetch: fakeJira({ status: 401 }).fetch, sleep: noSleep }).teams().catch((e: Error) => e);
    expect(err).toMatchObject({ code: 'auth' });
    expect((err as Error).message).not.toContain(TOKEN);
    const busy = await new JiraProvider(KEY, { fetch: fakeJira({ status: 503 }).fetch, sleep: noSleep, maxRetries: 1 }).changed('10100', undefined).catch((e: Error) => e);
    expect(busy).toMatchObject({ code: 'remote' });
  });

  it('asks for the project’s recent changes in minutes, and leaves out what it saw', async () => {
    const jira = fakeJira();
    jira.add({ summary: 'Old' });
    const provider = new JiraProvider(KEY, { fetch: jira.fetch, sleep: noSleep, now: () => Date.parse('2026-11-29T12:00:00.000Z') });
    const all = await provider.changed('10100', undefined);
    expect(all.map((i) => i.key)).toEqual(['PLAT-1']);
    expect((jira.sent.at(-1)!.body as { jql: string }).jql).toBe('project = 10100 AND (statusCategory != Done OR updated >= "-20160m") ORDER BY updated ASC');
    const later = await provider.changed('10100', all[0]!.updatedAt);
    expect(later).toEqual([]);
    expect((jira.sent.at(-1)!.body as { jql: string }).jql).toMatch(/^project = 10100 AND updated >= "-\d+m" ORDER BY updated ASC$/);
  });

  it('creates an issue as a Task, moves it through the workflow, and leaves out a field the screen doesn’t have', async () => {
    const jira = fakeJira({ refusePriority: true });
    const provider = new JiraProvider(KEY, { fetch: jira.fetch, sleep: noSleep });
    const made = await provider.create('10100', { title: 'Rate limits', description: 'Per key.\n\n## Acceptance criteria\n\n- [ ] 429', status: 'in_progress', priority: 'high', labels: ['api', 'two words'], due: '2026-12-01' });
    expect(made).toMatchObject({ key: 'PLAT-1', url: 'https://acme.atlassian.net/browse/PLAT-1', title: 'Rate limits', status: 'in_progress', labels: ['api', 'two-words'], due: '2026-12-01' });
    expect(made.description).toBe('Per key.\n\n## Acceptance criteria\n\n- [ ] 429');
    const creates = jira.sent.filter((s) => s.method === 'POST' && s.path === '/rest/api/3/issue');
    expect(creates).toHaveLength(2);
    expect((creates[1]!.body as { fields: Record<string, unknown> }).fields).toMatchObject({ issuetype: { id: 't-task' }, project: { id: '10100' } });
    expect('priority' in (creates[1]!.body as { fields: Record<string, unknown> }).fields).toBe(false);

    // A sub-task under a standard issue is a Subtask.
    await provider.create('10100', { title: 'Child', description: '', status: 'todo', priority: 'none', labels: [], parent: made.id });
    const child = jira.sent.filter((s) => s.method === 'POST' && s.path === '/rest/api/3/issue').at(-1)!;
    expect((child.body as { fields: Record<string, unknown> }).fields).toMatchObject({ issuetype: { id: 't-sub' }, parent: { id: made.id } });
  });
});

describe('a board synced with Jira', () => {
  it('brings issues over, sends tasks made here, and keeps both in step', async () => {
    const store = new Store(initialState('room'));
    const project: Project = { id: 'api', name: 'bob-api', root: '/tmp/bob-api', base: 'main', workspaces: [] };
    store.dispatch({ type: 'projects', projects: [project] });
    const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name, saveDelayMs: 0 });
    const jira = fakeJira();
    const there = jira.add({ summary: 'Export invoices', description: markdownToAdf('Finance asked.\n\n## Acceptance criteria\n\n- [ ] A button'), labels: ['Billing'] });
    const sync = new TaskSync({ store, board, file: null, jira: { fetch: jira.fetch, sleep: noSleep }, soonMs: 0 });

    const { teams } = await sync.teams('jira', KEY);
    expect(teams.map((t) => t.key)).toEqual(['PLAT']);
    await sync.connect('api', { provider: 'jira', key: KEY, teamId: '10100', auto: false });
    await sync.settled();
    const came = board.list().find((i) => i.link?.id === there.id)!;
    expect(came).toMatchObject({ title: 'Export invoices', labels: ['billing'], brief: { goal: 'Finance asked.', acceptance: '- [ ] A button' }, link: { provider: 'jira', key: 'PLAT-1', url: 'https://acme.atlassian.net/browse/PLAT-1' } });
    expect(store.getState().board.sync?.api).toMatchObject({ provider: 'jira', team: 'Platform', teamKey: 'PLAT', linked: 1 });
    expect(JSON.stringify(store.getState())).not.toContain(TOKEN);

    // Made here: sent there. Changed here: the change goes, through the workflow for its status.
    const mine = board.create({ projectId: 'api', title: 'Rate limits', status: 'todo' }, me);
    await sync.sync('api');
    const sent = [...jira.issues.values()].find((i) => i.fields.summary === 'Rate limits')!;
    expect(board.get(mine.id)!.link?.key).toBe(sent.key);
    board.update(mine.id, { status: 'in_review', title: 'Rate limits per key' }, me);
    await sync.sync('api');
    expect(sent.fields).toMatchObject({ summary: 'Rate limits per key', status: STATUSES.review });

    // Changed there: it comes here.
    jira.edit(there.id, { summary: 'Export invoices as PDF', status: STATUSES.done });
    await sync.sync('api');
    expect(board.get(came.id)).toMatchObject({ title: 'Export invoices as PDF', status: 'done' });
  });
});
