import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController, shareNameOf } from '../src/core/workspace-controller.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';
import { screenOver, waitFor } from './helpers.js';
import type { ClientStore } from '../src/client/client-store.js';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

let store: Store;
let screen: ClientStore;
let shares: ShareService;
let ctl: WorkspaceController;
let toasts: string[];
let trashed: string[];
let asked: Array<{ prompt: string; channel: string }>;
let askedInPlan: boolean[];
let repo: string;
let claude: string;

beforeEach(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-ctl-')));
  repo = path.join(base, 'code', 'app');
  claude = path.join(base, 'claude');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '--bare', '-b', 'main', path.join(base, 'app.git')], { stdio: 'pipe' });
  sh(repo, 'init', '-b', 'main');
  sh(repo, 'config', 'user.email', 't@t'); // Beluga's own commits and merges need an identity (CI has none)
  sh(repo, 'config', 'user.name', 'T');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-m', 'init');
  sh(repo, 'remote', 'add', 'origin', path.join(base, 'app.git'));
  sh(repo, 'push', '-u', 'origin', 'main');
  sh(repo, 'remote', 'set-head', 'origin', 'main');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  store = new Store(initialState('room'));
  shares = new ShareService([]);
  toasts = [];
  trashed = [];
  asked = [];
  askedInPlan = [];
  const shown = screenOver(store);
  screen = shown.screen;
  ctl = new WorkspaceController({
    manager: new WorkspaceManager(wsStore),
    store,
    shares,
    selfId: () => 'me',
    toast: (t) => void toasts.push(t),
    intend: shown.intend,
    askClaude: (prompt, channel) => {
      asked.push({ prompt, channel });
      askedInPlan.push(store.getState().planMode[channel] === true);
    },
    claudeHome: claude,
    moveToTrash: async (dir) => void trashed.push(dir),
  });
  await ctl.refresh();
});

const projectId = () => store.getState().projects.find((p) => p.root)!.id;

describe('WorkspaceController', () => {
  it('publishes projects and makes every workspace a private share', () => {
    const app = store.getState().projects.find((p) => p.root)!;
    const main = app.workspaces[0]!;
    expect(app.name).toBe('app');
    expect(shares.canAccess(shareNameOf(main.id), 'me', 'me')).toBe(true);
    expect(shares.canAccess(shareNameOf(main.id), 'bob', 'me')).toBe(false);
    expect(shares.infos).toEqual([]); // never advertised to the room
  });

  it('a Plastic land (plastic_land, merge_worktree with handleConflicts) that hits a conflict merges once its agent solved it (B2-147)', async () => {
    const ws = (await ctl.newWorktree(projectId(), 'land-conflict'))!;
    const mgr = ctl.manager;
    const find = mgr.find.bind(mgr);
    vi.spyOn(mgr, 'find').mockImplementation((id) => (id === ws.id ? { ...find(id)!, base: '/main', plasticTask: { rep: 'game@example.com:8087' } } : find(id)) as ReturnType<typeof find>);
    vi.spyOn(mgr, 'land').mockResolvedValue({ ok: false, reason: 'conflict', files: ['a.txt'] });
    vi.spyOn(mgr, 'bringParentIn').mockResolvedValue(['a.txt']);
    const merge = vi.spyOn(mgr, 'merge').mockResolvedValue({ ok: true });
    vi.spyOn(mgr, 'markMerged').mockResolvedValue(undefined as never);
    store.dispatch({ type: 'identity', selfId: 'me', isHost: true });
    expect(await ctl.land(ws.id)).toMatchObject({ reason: 'conflict', solving: true });
    await waitFor(() => asked.some((a) => a.channel === `ws:${ws.id}`));
    expect(merge).not.toHaveBeenCalled();
    const ev = { type: 'agent_event' as const, owner: 'me', requestId: 'l1', requester: 'me', text: '', ts: 1, channel: `ws:${ws.id}` };
    store.dispatch({ ...ev, event: 'started' });
    store.dispatch({ ...ev, event: 'done' });
    await waitFor(() => merge.mock.calls.length === 1);
    vi.restoreAllMocks();
  });

  it('the main checkout is no conversation (BLG-70): opening it opens the project’s home, Claude never runs there, and New Chat makes a new chat each time', async () => {
    const main = store.getState().projects.find((p) => p.root)!.workspaces.find((w) => w.kind === 'main')!;
    ctl.open(main.id);
    expect(screen.getState().view).toEqual({ kind: 'project', id: projectId() });
    expect(screen.getState().tabs).not.toContain(main.id);
    expect(ctl.place(`ws:${main.id}`)).toBeUndefined();
    expect(ctl.ensureLoaded(main.id)).toBeUndefined();
    const a = await ctl.newChat(projectId(), 'first question');
    const b = await ctl.newChat(projectId(), 'second question');
    expect(a!.id).not.toBe(b!.id);
    const chats = store.getState().projects.find((p) => p.root)!.workspaces.filter((w) => w.kind === 'chat');
    expect(chats.map((w) => w.name).sort()).toEqual(['first question', 'second question']);
    expect(ctl.place(`ws:${a!.id}`)?.cwd).toBe(repo);
  });
});

describe('Check In… in pending changes mode', () => {
  it('says why the work can’t be put in the main folder, and checks nothing in', async () => {
    const m = ctl.manager as unknown as Record<string, unknown>;
    const real = { find: m.find, land: m.land, checkInPending: m.checkInPending };
    let checkedIn = false;
    // An older task with a folder of its own (legacy): its work is put in the main folder first.
    m.find = () => ({ id: 'w1', name: 'task', base: '/main', path: '/tasks/w1', projectRoot: '/code/game', plasticTask: { pendingMode: { laid: {} } } });
    m.land = async () => ({ ok: false, reason: 'dirty', files: ['ignore.conf'] });
    m.checkInPending = async () => ((checkedIn = true), { checkedIn: [] });
    expect(await ctl.checkInPending('w1', 'Ignore exports')).toBe(false);
    expect(checkedIn).toBe(false);
    expect(toasts.at(-1)).toContain('ignore.conf');
    Object.assign(m, real);
  });
});

describe('pending changes tasks in a Plastic main folder (B22-41)', () => {
  it('take turns there: a second task’s message waits, its chat says for which task, and goes once that turn ends', async () => {
    const mgr = ctl.manager;
    const task = (id: string, name: string) => ({ id, name, projectId: 'p', kind: 'worktree', path: repo, projectRoot: repo, base: '/main', plasticTask: { rep: 'r', baseCs: 1, workspace: '', pendingMode: { laid: {} } } }) as unknown as Workspace;
    const tasks = new Map([task('t1', 'jump'), task('t2', 'enemy')].map((w) => [w.id, w]));
    vi.spyOn(mgr, 'find').mockImplementation((id) => tasks.get(id));
    vi.spyOn(mgr, 'list', 'get').mockReturnValue([{ id: 'p', root: repo, workspaces: [...tasks.values()] }] as never);
    vi.spyOn(mgr, 'land').mockResolvedValue({ ok: true, landed: 0, pending: true });
    const begun: string[] = [];
    vi.spyOn(mgr, 'beginMainTurn').mockImplementation(async (id) => (begun.push(id), {}));
    store.dispatch({ type: 'identity', selfId: 'me', isHost: true });
    const ev = { type: 'agent_event' as const, owner: 'me', requestId: 'q1', requester: 'me', text: '', ts: 1, channel: 'ws:t1' };
    store.dispatch({ ...ev, event: 'started' });
    // t2 is a new task: its first message's card (making the worktree) shows already, yet it waits too.
    store.dispatch({ ...ev, requestId: 'q2', channel: 'ws:t2', event: 'started' });
    expect(ctl.holdForMainFolder('ws:t2', 'q2')?.id).toBe('t2');
    expect(ctl.waitingForTurn('ws:t2')?.id).toBe('t2');
    let went = 0;
    expect(ctl.holdAsk('ws:t2', { go: () => void went++, drop: () => undefined })).toBe(true);
    await waitFor(() => store.getState().log.some((l) => l.type === 'system' && l.channel === 'ws:t2' && l.text.includes('jump')));
    expect([went, begun.length]).toEqual([0, 0]);
    store.dispatch({ ...ev, event: 'done' });
    await waitFor(() => went === 1);
    expect(begun).toEqual(['t2']);
    // Let go, its message goes now (it doesn't join the line again behind its own card).
    expect(ctl.holdForMainFolder('ws:t2', 'q2')).toBeUndefined();
    vi.restoreAllMocks();
  });

  it('an archived task no longer holds the main folder: the next one’s message goes, and no chat names it (B22-67)', async () => {
    const mgr = ctl.manager;
    const task = (id: string, name: string, archived = false) => ({ id, name, projectId: 'p', kind: 'worktree', path: repo, projectRoot: repo, base: '/main', archived, plasticTask: { rep: 'r', baseCs: 1, workspace: '', pendingMode: { laid: {} } } }) as unknown as Workspace;
    const tasks = new Map([task('t3', 'gone-task'), task('t4', 'next')].map((w) => [w.id, w]));
    vi.spyOn(mgr, 'find').mockImplementation((id) => tasks.get(id));
    vi.spyOn(mgr, 'list', 'get').mockImplementation(() => [{ id: 'p', root: repo, workspaces: [...tasks.values()] }] as never);
    const begun: string[] = [];
    vi.spyOn(mgr, 'beginMainTurn').mockImplementation(async (id) => (begun.push(id), {}));
    store.dispatch({ type: 'identity', selfId: 'me', isHost: true });
    // t3's turn begins (its message let go, its run not started yet), then it is archived.
    expect(ctl.holdForMainFolder('ws:t3', 'q3')?.id).toBe('t3');
    let t3went = 0;
    ctl.holdAsk('ws:t3', { go: () => void t3went++, drop: () => undefined });
    await waitFor(() => t3went === 1);
    tasks.set('t3', task('t3', 'gone-task', true));
    expect(ctl.holdForMainFolder('ws:t4', 'q4')?.id).toBe('t4');
    let went = 0;
    expect(ctl.holdAsk('ws:t4', { go: () => void went++, drop: () => undefined })).toBe(true);
    await waitFor(() => went === 1);
    expect(begun).toEqual(['t3', 't4']);
    expect(store.getState().log.some((l) => l.type === 'system' && l.channel === 'ws:t4' && l.text.includes('gone-task'))).toBe(false);
    vi.restoreAllMocks();
  });
});
