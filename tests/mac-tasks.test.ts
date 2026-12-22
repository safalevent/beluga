import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { type Actor, prefixFor } from '../src/core/board/model.js';
import { Store, initialState } from '../src/core/store.js';
import { createMockBackend } from '../src/agent/mock.js';
import type { RoomBridge } from '../src/agent/types.js';
import { BoardWork } from '../src/core/board/work.js';
import { DEFAULT_TASKS_PREFS, boardChoices, boardRepos, boardToShow, pickedRepos, reposLabel, fromV1TasksPrefs, checklist, onIt, onItTip, onItWords, readTasksPrefs, scopeCounts, scoped, toggleCheck, toggleOpened, untucked } from '../packages/mac/src/tasks/tasks-model.js';
import { NO_TEAM, canAssign } from '../src/core/team/model.js';
import type { Project } from '../src/workspaces/types.js';

/** The Tasks screens' pure parts, and the words tasks are shown in. */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' };

function board() {
  const store = new Store(initialState('room'));
  const projects: Project[] = [{ id: 'api', name: 'bob-api', root: '/tmp/api', base: 'main', workspaces: [] }];
  store.dispatch({ type: 'projects', projects });
  const b = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  return { store, b };
}

describe('keys and titles', () => {
  it('prefixes from project names, unique', () => {
    expect(prefixFor('bob-api')).toBe('BOB');
    expect(prefixFor('landing')).toBe('LND');
    expect(prefixFor('my-cool-app')).toBe('MCA');
    expect(prefixFor('klaudPlugins')).toBe('KP');
    expect(prefixFor('bob-api', new Set(['BOB']))).toBe('BOB2');
    expect(prefixFor('x')).toBe('XX');
  });
});

describe('the Tasks view', () => {
  it('reads saved prefs kindly', () => {
    expect(readTasksPrefs(null)).toEqual(DEFAULT_TASKS_PREFS);
    expect(readTasksPrefs('{oops')).toEqual(DEFAULT_TASKS_PREFS);
    expect(readTasksPrefs(JSON.stringify({ scope: 'backlog', display: 'board', project: 'api', who: 'claude:p-me', folded: ['done', 'nope'], opened: ['i-1', 2] }))).toEqual({ scope: 'backlog', display: 'board', project: 'api', board: '', repos: [], who: 'claude:p-me', labels: [], hiddenLabels: [], folded: ['done'], opened: ['i-1'], sort: 'default' });
    // "My Tasks" mixed projects: it's gone (an old window's choice reads as Active).
    expect(readTasksPrefs(JSON.stringify({ scope: 'mine', display: 1 }))).toMatchObject({ scope: 'active', display: 'board', who: '' });
    expect(readTasksPrefs(fromV1TasksPrefs(JSON.stringify({ scope: 'backlog', display: 'list' })))).toMatchObject({ scope: 'backlog', display: 'board' });
    expect(readTasksPrefs(JSON.stringify({ sort: 'updated' })).sort).toBe('updated');
    expect(readTasksPrefs(JSON.stringify({ sort: 'sideways' })).sort).toBe('default');
  });

  it('tucks sub-tasks under their epic until it’s opened out, unless the epic isn’t shown or a filter is on', () => {
    const { store, b } = board();
    const epic = b.create({ projectId: 'api', title: 'Epic' }, me);
    const a = b.create({ projectId: 'api', title: 'A', parent: epic.key }, me);
    const c = b.create({ projectId: 'api', title: 'C' }, me);
    const all = store.getState().board.issues;
    const ids = (r: ReturnType<typeof untucked>) => r.shown.map((i) => i.id);
    expect(untucked(all, [])).toMatchObject({ hidden: 1, tucked: [epic.id] });
    expect(ids(untucked(all, []))).not.toContain(a.id);
    expect(ids(untucked(all, []))).toContain(c.id);
    expect(untucked(all, [epic.id])).toEqual({ shown: all, hidden: 0, tucked: [] });
    expect(untucked(all.filter((i) => i.id !== epic.id), []).hidden).toBe(0);
    expect(untucked(all, [], 'A').hidden).toBe(0);
    expect(toggleOpened(toggleOpened([], epic.id), epic.id)).toEqual([]);
  });

  it('never mixes projects', () => {
    const { store, b } = board();
    store.dispatch({ type: 'projects', projects: [...store.getState().projects, { id: 'land', name: 'landing', root: '/tmp/l', base: 'main', workspaces: [] }] });
    b.create({ projectId: 'api', title: 'Api task' }, me);
    b.create({ projectId: 'land', title: 'Landing task' }, me);
    expect(scoped(store.getState().board, { scope: 'all', project: 'land', who: '' }, 'p-me').map((i) => i.title)).toEqual(['Landing task']);
  });

  it('offers every repo’s board and boards of several; a repo’s board shows what runs in it from other boards', () => {
    const { store, b } = board();
    const projects = [{ id: 'api', name: 'api' }, { id: 'land', name: 'landing' }];
    store.dispatch({ type: 'projects', projects: [...store.getState().projects, { id: 'land', name: 'landing', root: '/tmp/l', base: 'main', workspaces: [] }] });
    b.create({ projectId: 'api', title: 'Api task' }, me);
    const id = b.createBoard({ name: 'Launch', repos: ['api', 'land'] });
    const hero = b.create({ projectId: 'land', board: id, title: 'Hero' }, me);
    const s = store.getState().board;
    const choices = boardChoices(s, projects);
    // A repo's board stays offered even when all its work is on a board of several (BLG-559).
    expect(choices.map((c) => [c.name, c.repos, c.own])).toEqual([['api', ['api'], false], ['landing', ['land'], false], ['Launch', ['api', 'land'], true]]);
    // landing's board shows Hero, a visitor from Launch; Launch shows it as its own.
    expect(scoped(s, { scope: 'all', project: 'land', who: '' }, 'p-me').map((i) => i.id)).toEqual([hero.id]);
    expect(scopeCounts(s, 'land', '', 'p-me').all).toBe(1);
    expect(scoped(s, { scope: 'all', project: 'api', who: '' }, 'p-me').map((i) => i.title)).toEqual(['Api task']);
    // A repo asked for opens its own board; the last board stays while it covers your last repo.
    expect(boardToShow(s, choices, 'land', '', '')).toBe('land');
    expect(boardToShow(s, choices, undefined, 'api', id)).toBe(id);
    expect(boardToShow(s, choices, undefined, 'api', '')).toBe('api');
    expect(boardRepos(s, id, projects)).toEqual(['api', 'land']);
    expect(scoped(s, { scope: 'all', project: id, who: '', repos: ['land'] }, 'p-me').map((i) => i.id)).toEqual([hero.id]);
    expect(pickedRepos(['land', 'gone'], ['api', 'land'])).toEqual(['land']);
    expect(reposLabel([], () => undefined)).toBe('All repos');
    expect(reposLabel(['land'], () => 'landing')).toBe('landing');
    expect(reposLabel(['api', 'land'], () => 'x')).toBe('2 repos');
  });

  it('who is on a task now, apart from who it is for: you first, teammates, whose Claude is at work (BLG-278)', () => {
    const me = { id: 'p-me', name: 'Kay' };
    expect(onIt(me, { here: false, running: false }, [])).toEqual([]);
    const both = onIt(me, { here: true, running: true }, [{ peerId: 'p-me', name: 'Kay' }, { peerId: 'p-ata', name: 'ata' }]);
    expect(both.map((p) => [p.name, p.you, p.running])).toEqual([['Kay', true, true], ['ata', false, false]]);
    expect(onItWords(both)).toBe('You and ata · working');
    expect(onItWords(onIt(me, { here: false, running: false }, [{ peerId: 'p-ata', name: 'ata' }]))).toBe('ata · on it');
    expect(onItWords(onIt(me, { here: false, running: false }, [{ peerId: 'a', name: 'a' }, { peerId: 'b', name: 'b' }, { peerId: 'c', name: 'c' }]))).toBe('a, b and 1 more · on it');
    expect(onItTip(both[0]!, 'Running npm test')).toBe('Your agent is working: Running npm test');
    expect(onItTip({ ...both[1]!, running: true })).toBe('ata’s agent is working on it');
  });

  it('gives a project’s tasks only to you or its teammates (BLG-299)', () => {
    const team = { ...NO_TEAM, enabled: true, teams: { api: { projectId: 'api', repo: 'acme/api', mates: [{ peerId: 'p-ata', name: 'ata', since: 1 }] } } };
    expect(canAssign(team, 'api', 'p-me', 'p-ata')).toBe(true);
    expect(canAssign(team, 'api', 'p-me', 'p-me')).toBe(true);
    expect(canAssign(team, 'api', 'p-me', undefined)).toBe(true);
    expect(canAssign(team, 'api', 'p-me', 'p-mia')).toBe(false);
    expect(canAssign(team, 'web', 'p-me', 'p-ata')).toBe(false);
  });
});

describe('words', () => {
  it('checklists: counted, and ticked one at a time', () => {
    const text = '- [x] One\n- [ ] Two\nnote\n* [ ] Three';
    expect(checklist(text)).toEqual({ done: 1, deferred: 0, notDone: 0, open: 2, total: 3 });
    expect(toggleCheck(text, 1)).toBe('- [x] One\n- [x] Two\nnote\n* [ ] Three');
    expect(toggleCheck(text, 0)).toBe('- [ ] One\n- [ ] Two\nnote\n* [ ] Three');
    expect(checklist(undefined)).toMatchObject({ done: 0, total: 0 });
  });
});

describe('the demo’s Claude', () => {
  it('keeps the task it’s doing true: a note, a decision, notes for the next agent', async () => {
    const { store, b } = board();
    const work = new BoardWork({ store, board: b, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
    const issue = b.create({ projectId: 'api', title: 'Auth' }, me);
    b.linkWorktree(issue.key, 'w1', {}, me);
    const tools = work.forRun('ws:w1', 'p-me')!.tools!;
    const events: string[] = [];
    await createMockBackend({} as RoomBridge, 0).run({
      prompt: 'implement the auth middleware',
      requesterName: 'Kay',
      viaAgent: false,
      context: [],
      scope: 'folder',
      signal: new AbortController().signal,
      onEvent: (_k, t) => events.push(t),
      onFileTouched: () => undefined,
      canUseTool: async () => true,
      board: tools,
    });
    const now = b.need(issue.key);
    expect(events).toContain('task_note BOB-1');
    expect(now.brief.decisions).toContain('middleware');
    expect(now.brief.handoff).toContain('Next:');
    expect(now.activity.filter((a) => a.by.kind === 'claude')).toHaveLength(3);
  });
});
