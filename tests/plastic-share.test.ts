import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { packFork, placeFork, unpackFork } from '../src/core/friend-share/fork.js';
import { ShareMsg } from '../src/core/friend-share/protocol.js';
import { sendBranches, takeBranches } from '../src/core/plans/move-git.js';
import { continueOn } from '../src/machines/move.js';
import { MoveAsk } from '../src/machines/move-plan.js';
import { RemoteWork, type RemoteWorkDeps } from '../src/core/remote-work.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { BodyInput } from '../src/protocol.js';
import { sameRepo } from '../src/shared/repo-key.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { changesetGuid, changesetHere, dropLeftShelves, shelveFiles } from '../src/workspaces/plastic-shelve.js';
import { pendingFiles } from '../src/workspaces/plastic-tasks.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';
import { fakeCm, verb } from './fake-cm.js';

/**
 * Sharing a Plastic-mode project's tasks (docs/plastic.md, Sharing): the project is found on another
 * computer by its repository, work travels as {repository, branch, changeset} (the server has the
 * rest) plus a pack of what isn't checked in yet, all against a fake cm.
 */

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

const REP = 'Cloud Repositories/my game@team@example.com';
const ID = `plastic:${REP}`;

const dirs: string[] = [];
const home = process.env.BELUGA_HOME;
beforeEach(() => {
  process.env.BELUGA_HOME = tmp('home');
});
afterEach(() => {
  process.env.BELUGA_HOME = home;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(label: string): string {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-pshare-${label}-`)));
  dirs.push(d);
  return d;
}

/** A computer with a Plastic project on /main (cs:7). Each folder's branch is the one it was switched to; `pending` is what a folder's cm status lists. */
async function computer(label: string, extra: (args: readonly string[], cwd: string) => string | undefined = () => undefined) {
  const base = tmp(label);
  const root = path.join(base, 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  const on = new Map<string, string>();
  const pending = new Map<string, string>();
  const { cm, calls } = fakeCm((args, cwd) => {
    const own = extra(args, cwd);
    if (own !== undefined) return own;
    if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:7 - head)\n` : `${on.get(cwd) ?? '/main'}@${REP} (cs:9 - head)\n`;
    if (args[0] === 'status') return pending.get(cwd) ?? 'STATUS 9 game\n';
    if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
    if (args[0] === 'switch') on.set(cwd, args[1]!.replace(/^br:/, ''));
    if (args[0] === 'checkin') pending.delete(cwd);
    return '';
  });
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(store);
  mgr.cm = cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  mgr.addProject(root);
  await mgr.refresh();
  return { base, root, mgr, cm, calls, pending, project: () => mgr.list.find((p) => p.root === root)! };
}

const line = (state: string, ...abs: string[]): string => `${state} ${abs.join(' ')} False NO_MERGES`;
const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const filesIn = (dir: string): string[] => (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[]).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();

describe('the same Plastic project on another computer', () => {
  it('is found by its repository (a name with a space); a git URL never finds it', async () => {
    const a = await computer('a');
    expect(await a.mgr.remoteOf(a.project().id)).toBe(ID);
    expect((await a.mgr.projectForRemote(ID))?.root).toBe(a.root);
    expect(await a.mgr.projectForRemote('plastic:Cloud Repositories/other@team@example.com')).toBeUndefined();
    expect(await a.mgr.projectForRemote('https://example.com/team/game.git')).toBeUndefined();
    expect(sameRepo(ID, ` ${ID}`)).toBe(true);
    expect(sameRepo(ID, 'https://example.com/team/game')).toBe(false);
    // A friend's Beluga reads it in a shared project's message, with the branch its main folder is on.
    const msg = { k: 'project', id: 'p1', name: 'game', role: 'contribute', worktrees: [], members: [], repo: ID, plastic: { base: '/main' } };
    expect(ShareMsg.safeParse(msg).success).toBe(true);
    expect(ShareMsg.safeParse({ ...msg, plastic: { base: "/main/with'quote" } }).success).toBe(false);
    expect(ShareMsg.safeParse({ ...msg, plastic: { base: '/main/with space' } }).success).toBe(true);
  });
});

/** A folder's cm status as codes by path, that `add`, a shelve and `undocheckout --keepchanges` turn as cm 11 does (checked on a Unity Cloud workspace). */
function statusOf(dir: string, codes: Record<string, string>) {
  const at = (rel: string): string => path.join(dir, rel);
  const turn = (paths: string, map: Record<string, string>): void => {
    for (const abs of paths.split('\n')) {
      const rel = Object.keys(codes).find((r) => at(r) === abs);
      if (rel && map[codes[rel]!]) codes[rel] = map[codes[rel]!]!;
    }
  };
  const fake = fakeCm((args) => {
    const input = fake.calls.at(-1)?.input ?? '';
    if (args[0] === 'status') return ['STATUS 9 game', ...Object.entries(codes).map(([rel, code]) => line(code, at(rel)))].join('\r\n');
    // cm adds a new file's new folders with it.
    if (args[0] === 'add') turn([...new Set(input.split('\n').flatMap((f) => [f, path.dirname(f)]))].join('\n'), { PR: 'AD' });
    if (verb({ cwd: dir, args }) === 'shelveset create') {
      turn(input, { CH: 'CO', LD: 'DE' });
      return `sh:12@${REP}\n`;
    }
    if (args[0] === 'undocheckout') turn(input, { AD: 'PR', CO: 'CH', DE: 'LD' });
    return '';
  });
  return fake;
}

describe('a shelve of a task’s pending work', () => {
  it('names only its own files (a new one added first), leaves secrets and .beluga out, and puts every state back without an undo', async () => {
    const dir = tmp('task');
    for (const f of ['m.txt', path.join('new dir', 'n.txt'), path.join('new dir', '.env'), '.env', path.join('.beluga', 'scratch', 'x.md'), 'owner.txt']) write(path.join(dir, f), `${f}\n`);
    const codes: Record<string, string> = { 'm.txt': 'CH', 'new dir': 'PR', 'new dir/n.txt': 'PR', 'new dir/.env': 'PR', 'gone.txt': 'LD', '.env': 'CH', '.beluga/scratch/x.md': 'PR', 'owner.txt': 'CH' };
    const before = { ...codes };
    const { cm, calls } = statusOf(dir, codes);
    // The task's files: all but the owner's.
    const own = (await pendingFiles(cm, dir)).filter((f) => f.path !== 'owner.txt');
    const got = await shelveFiles(cm, dir, own, 'Beluga: jump handed to bob. Deleted once applied (beluga-shelve:abc)');
    expect(got).toEqual({ id: 12, left: ['new dir/.env', '.env', '.beluga/scratch/x.md'], files: [{ path: 'm.txt', gone: false }, { path: 'new dir/n.txt', gone: false }, { path: 'gone.txt', gone: true }] });
    const input = (v: string): string[] => calls.find((c) => verb(c) === v || verb(c, 1) === v)!.input!.split('\n').map((p) => path.relative(dir, p).split(path.sep).join('/'));
    expect(input('add')).toEqual(['new dir/n.txt']);
    expect(input('shelveset create')).toEqual(['m.txt', 'new dir/n.txt', 'gone.txt']);
    expect(calls.find((c) => verb(c) === 'shelveset create')!.args).toEqual(expect.arrayContaining(['--all', '--dependencies', '-c=Beluga: jump handed to bob. Deleted once applied (beluga-shelve:abc)']));
    expect(input('undocheckout').sort()).toEqual(['gone.txt', 'm.txt', 'new dir', 'new dir/n.txt']);
    expect(calls.find((c) => c.args[0] === 'undocheckout')!.args).toContain('--keepchanges');
    expect(calls.some((c) => c.args[0] === 'undo')).toBe(false);
    expect(codes).toEqual(before);
  });

  it('is found by its changeset’s GUID on the other side, never by a number that means another one there; a crash’s is deleted at the start', async () => {
    const guid = '952a980e-3f80-4c38-b2a2-fab0291dd5f8';
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'find' && args[1] === 'changeset') return args[2] === `where guid='${guid}'` ? '42\n' : args[2]?.startsWith('where guid') ? '' : `${guid}\n`;
      if (args[0] === 'find' && args[1] === 'shelve') return '3\n7\n';
      return '';
    });
    expect(await changesetGuid(cm, '/w', 9)).toBe(guid);
    expect(await changesetHere(cm, '/w', { cs: 9, guid })).toBe(42);
    expect(await changesetHere(cm, '/w', { cs: 9 })).toBe(9);
    await expect(changesetHere(cm, '/w', { cs: 9, guid: guid.replace('952a', '0000') })).rejects.toThrow(/isn’t on this Plastic server yet/);
    await expect(changesetHere(cm, '/w', { cs: 9, guid: "x' or 1=1" })).rejects.toThrow();
    calls.length = 0;
    expect(await dropLeftShelves(cm, '/w', 'beluga-shelve:abc')).toEqual([3, 7]);
    expect(calls.map((c) => c.args.join(' '))).toEqual(["find shelve where owner='me' and comment like '%beluga-shelve:abc%' --format={shelveid} --nototal", 'shelveset delete sh:3', 'shelveset delete sh:7']);
  });
});

describe('forking a friend’s Plastic task', () => {
  it('packs no commit and checks nothing in on their side; yours starts on a new branch at their changeset (by its GUID) with their shelve applied', async () => {
    const guid = '952a980e-3f80-4c38-b2a2-fab0291dd5f8';
    const ata = await computer('ata', (args) => {
      if (verb({ cwd: '', args }) === 'shelveset create') return `sh:5@${REP}\n`;
      if (args[0] === 'find' && args[2] === 'where changesetid=9') return `${guid}\n`;
      return undefined;
    });
    const task = await ata.mgr.createWorktree(ata.project().id, 'Jump');
    write(path.join(task.path, 'Jump.cs'), 'class Jump { int h = 2; }\n');
    write(path.join(task.path, '.env'), 'KEY=secret\n');
    write(path.join(task.path, '.beluga', 'scratch', '01-notes.md'), 'what I found\n');
    ata.pending.set(task.path, ['STATUS 9 game', line('CH', path.join(task.path, 'Jump.cs')), line('PR', path.join(task.path, '.env'))].join('\n'));
    const before = ata.calls.length;
    const shelved = await ata.mgr.shelveTask(task.id, 'Jump forked by kay');
    expect(shelved).toMatchObject({ id: 5, cs: 9, guid, left: ['.env'], files: [{ path: 'Jump.cs', gone: false }] });
    const out = tmp('outbox');
    const packed = await packFork({ id: 'f1', dir: task.path, name: task.name, branch: task.branch!, history: [{ from: 'ata', text: 'try a higher jump', ts: 1, byAgent: false }], have: [], out, plastic: { rep: REP, base: '/main', baseCs: 7, cs: shelved.cs, csGuid: guid, shelve: shelved.id!, left: [...shelved.left], changed: shelved.files.length } });
    expect(packed.meta).toMatchObject({ v: 2, branch: '/main/beluga-jump', plastic: { rep: REP, base: '/main', baseCs: 7, cs: 9, csGuid: guid, shelve: 5 }, changed: 1, scratch: 1 });
    expect(packed.meta.tip).toBeUndefined();
    expect(ata.calls.slice(before).map((c) => verb(c, 1)).filter((v) => !['status', 'find'].includes(v))).toEqual(['shelveset']);

    // The same changeset is cs:42 on kay's server: found by its GUID, never taken as kay's cs:9.
    const kay = await computer('kay', (args) => (args[0] === 'find' && args[2] === `where guid='${guid}'` ? '42\n' : undefined));
    const got = await unpackFork(await readFile(path.join(out, packed.file)), tmp('unpack'));
    const at = got.meta.plastic!;
    const mine = await kay.mgr.plasticTaskFrom(kay.project().id, 'My take', { branch: got.meta.branch, base: at.base, baseCs: at.baseCs, cs: await changesetHere(kay.cm, kay.root, { cs: at.cs, guid: at.csGuid }) });
    await placeFork(mine.path, got, 'ata', kay.cm);
    expect(mine).toMatchObject({ branch: '/main/beluga-my-take', base: '/main', plasticTask: { rep: REP, baseCs: 7, from: '/main/beluga-jump' } });
    const made = kay.calls.filter((c) => ['branch', 'workspace', 'switch', 'shelveset'].includes(c.args[0]!));
    expect(made.map((c) => verb(c))).toEqual(['branch create', 'workspace create', 'switch br:/main/beluga-my-take', 'shelveset apply']);
    expect(made[0]!.args).toContain('--changeset=cs:42');
    expect(made[3]).toMatchObject({ cwd: mine.path, args: ['shelveset', 'apply', 'sh:5', '--dontcheckout'] });
    expect(readFileSync(path.join(mine.path, '.beluga', 'scratch', '01-notes.md'), 'utf8')).toBe('what I found\n');
    expect(existsSync(path.join(mine.path, '.env'))).toBe(false);
  });

  it('a failed switch takes back the workspace, its folder and only the new branch', async () => {
    const kay = await computer('kay', (args) => {
      if (args[0] === 'switch') throw new Error('The server is unreachable');
      return undefined;
    });
    await expect(kay.mgr.plasticTaskFrom(kay.project().id, 'My take', { branch: '/main/beluga-jump', base: '/main', baseCs: 7, cs: 9 })).rejects.toThrow(/unreachable/);
    expect(kay.calls.slice(-2).map((c) => c.args.slice(0, 3).join(' '))).toEqual([`workspace delete ${kay.calls.find((c) => c.args[0] === 'workspace')!.args[3]}`, 'branch delete br:/main/beluga-my-take']);
    expect(existsSync(kay.calls.find((c) => c.args[0] === 'workspace')!.args[3]!)).toBe(false);
    expect(kay.calls.some((c) => c.args.includes('br:/main/beluga-jump') && c.args[0] !== 'switch')).toBe(false);
  });
});

/** Kay and bob, each a RemoteWork over their own manager, delivering to each other; bob answers hand-offs with `answers` in turn, then Allow. */
function handoffPair(kay: WorkspaceManager, bob: WorkspaceManager, answers: Array<'yes' | 'no' | 'expired'>) {
  const sent: BodyInput[] = [];
  const ids = { kay: 'p-kay-0123456789', bob: 'p-bob-0123456789' };
  const nodes: Record<string, RemoteWork> = {};
  const stores: Record<string, Store> = {};
  const node = (me: 'kay' | 'bob', mgr: WorkspaceManager): RemoteWork => {
    const other = me === 'kay' ? 'bob' : 'kay';
    const store = (stores[me] = new Store(initialState('test', 'ask')));
    store.dispatch({ type: 'peers', peers: [{ peerId: ids[other], name: other, shares: [], agent: true }] } as never);
    const controller = { manager: mgr, open: () => undefined, refresh: async () => void (await mgr.refresh()), archive: async (id: string) => (await mgr.archive(id), true) } as unknown as WorkspaceController;
    const deliver = (body: BodyInput): void => {
      const to = nodes[other]!;
      const from = ids[me];
      const b = body as never;
      if (body.kind === 'ws_handoff_check') void to.onHandoffCheck(from, b);
      else if (body.kind === 'ws_handoff_check_result') to.onHandoffCheckResult(from, b);
      else if (body.kind === 'ws_handoff') void to.onHandoff(from, b);
      else if (body.kind === 'ws_handoff_result') to.onHandoffResult(from, b);
    };
    const deps = {
      store,
      selfId: () => ids[me],
      send: (body: BodyInput) => (sent.push(body), queueMicrotask(() => deliver(body)), true),
      request: async () => undefined,
      shares: new ShareService([]),
      controller,
      sharing: { friends: false, invite: () => true, shareWithFriend: () => undefined },
      approve: async () => true,
      approveOrExpire: async () => answers.shift() ?? 'yes',
      runOnBehalf: () => undefined,
      runFor: () => undefined,
      askAndWait: async () => '## Handoff\n- [ ] sign-in screen',
      askOwnClaude: () => undefined,
      nameTask: async () => 'x',
      notify: () => undefined,
      toast: () => undefined,
      intend: () => undefined,
    } as unknown as RemoteWorkDeps;
    return (nodes[me] = new RemoteWork(deps));
  };
  const from = node('kay', kay);
  node('bob', bob);
  return { from, sent, stores, nodes, ids };
}

describe('handing a Plastic task to someone', () => {
  it('checks in first and sends no bundle; they switch to the same branch with no new one, and yours is archived', async () => {
    const kay = await computer('kay');
    const bob = await computer('bob');
    const task = await kay.mgr.createWorktree(kay.project().id, 'Add auth');
    kay.pending.set(task.path, ['STATUS 9 game', line('PR', path.join(task.path, 'Auth.cs'))].join('\n'));
    bob.calls.length = 0;

    // bob's answers to the hand-off requests, in turn: nobody answers in time, then No, then Allow.
    const { from, sent, stores, nodes, ids } = handoffPair(kay.mgr, bob.mgr, ['expired', 'no']);

    // Someone it can't go to: refused before anything is checked in, and the task's chat says why (the desktop draws no toasts).
    expect(await from.handoff(task.id, 'p-stranger-0123456789')).toBe(false);
    expect(kay.calls.some((c) => c.args[0] === 'checkin')).toBe(false);
    expect(stores.kay!.getState().log.some((l) => l.type === 'system' && l.channel === `ws:${task.id}` && l.level === 'warn')).toBe(true);

    // Nobody answered in time: not a no (BLG-1227). The task stays here and its chat says so; then a real No.
    const said = (re: RegExp) => stores.kay!.getState().log.some((l) => l.type === 'system' && l.channel === `ws:${task.id}` && re.test(l.text));
    expect(await from.handoff(task.id, ids.bob)).toBe(true);
    await waitFor(() => said(/Not handed off: bob didn't answer in time, so it stays with you/));
    expect(said(/said no/)).toBe(false);
    expect(kay.mgr.find(task.id)?.archived).toBeFalsy();
    expect(await from.handoff(task.id, ids.bob)).toBe(true);
    await waitFor(() => said(/Not handed off: bob said no to taking it over/));
    expect(kay.mgr.find(task.id)?.archived).toBeFalsy();

    expect(await from.handoff(task.id, ids.bob)).toBe(true);
    const checkin = kay.calls.find((c) => c.args[0] === 'checkin')!;
    expect(checkin.args).toContain('-c=Work in progress: hand off to bob');
    const offer = sent.find((b) => b.kind === 'ws_handoff') as Extract<BodyInput, { kind: 'ws_handoff' }>;
    expect(offer).toMatchObject({ remote: ID, ws: { branch: '/main/beluga-add-auth', base: '/main' } });
    expect(offer.bundle).toBeUndefined();

    await waitFor(() => kay.mgr.find(task.id)?.archived === true, 10_000); // archiving first stops what runs in the folder: seconds on Windows
    const theirs = bob.mgr.list.flatMap((p) => p.workspaces).find((w) => w.handedFrom === 'kay')!;
    expect(theirs).toMatchObject({ branch: '/main/beluga-add-auth', base: '/main', plasticTask: { rep: REP } });
    expect(bob.calls.map((c) => verb(c))).toContain('switch br:/main/beluga-add-auth');
    expect(bob.calls.some((c) => c.args[0] === 'branch')).toBe(false);
    // Only one folder checks in to the branch: kay's went.
    expect(kay.calls.some((c) => verb(c) === 'workspace delete' && c.args[2] === task.path)).toBe(true);
    for (const n of Object.values(nodes)) n.stop();
  });

  it('a Straight to P task goes as a shelve, nothing checked in; a No and a failed apply keep it here, and each shelve is deleted', async () => {
    const guid = '952a980e-3f80-4c38-b2a2-fab0291dd5f8';
    let shelves = 20;
    const kay = await computer('kay', (args) => {
      if (verb({ cwd: '', args }) === 'shelveset create') return `sh:${++shelves}@${REP}\n`;
      if (args[0] === 'find' && args[1] === 'changeset') return `${guid}\n`;
      return undefined;
    });
    let applies = 0;
    const bob = await computer('bob', (args) => {
      // Its head of /main, and the GUID's changeset: cs:9 here too.
      if (args[0] === 'find' && args[1] === 'changeset') return '9\n';
      if (verb({ cwd: '', args }) === 'shelveset apply' && ++applies === 1) throw new Error('You have no permission to read the shelve');
      return undefined;
    });
    const task = await kay.mgr.createWorktree(kay.project().id, 'Fix HUD', undefined, { landOnBase: true });
    expect(task.branch).toBeUndefined();
    write(path.join(task.path, 'Hud.cs'), 'class Hud { int coins; }\n');
    write(path.join(task.path, '.env'), 'KEY=secret\n');
    kay.pending.set(task.path, ['STATUS 9 game', line('CH', path.join(task.path, 'Hud.cs')), line('PR', path.join(task.path, '.env'))].join('\n'));
    const { from, sent, stores, nodes, ids } = handoffPair(kay.mgr, bob.mgr, ['no']);
    const said = (re: RegExp) => stores.kay!.getState().log.some((l) => l.type === 'system' && l.channel === `ws:${task.id}` && re.test(l.text));
    const dropped = (id: number) => kay.calls.some((c) => c.args.join(' ') === `shelveset delete sh:${id}`);

    // A No (a cancel): the shelve goes, the task stays.
    expect(await from.handoff(task.id, ids.bob)).toBe(true);
    await waitFor(() => said(/bob said no/) && dropped(21));
    // bob can't apply it: the task stays here, its chat says why, and the shelve goes.
    expect(await from.handoff(task.id, ids.bob)).toBe(true);
    await waitFor(() => said(/Not handed off: .*no permission to read the shelve/) && dropped(22));
    expect(kay.mgr.find(task.id)?.archived).toBeFalsy();
    // Then it goes: bob gets a Straight to /main task of his own with the shelve applied in its folder, and the secret's name.
    // bob doesn't fully trust kay: his env files stay out of it, as for any hand-off.
    const envCopy = vi.spyOn(bob.mgr as unknown as { copyPlasticEnv: () => Promise<object> }, 'copyPlasticEnv');
    expect(await from.handoff(task.id, ids.bob)).toBe(true);
    const offer = sent.filter((b) => b.kind === 'ws_handoff').at(-1) as Extract<BodyInput, { kind: 'ws_handoff' }>;
    expect(offer).toMatchObject({ ws: { branch: '', base: '/main' }, pending: { on: '/main', cs: 9, guid, shelve: 23, straight: true, files: [{ path: 'Hud.cs', gone: false }], left: ['.env'] } });
    await waitFor(() => kay.mgr.find(task.id)?.archived === true && dropped(23), 10_000);
    const theirs = bob.mgr.list.flatMap((p) => p.workspaces).find((w) => w.handedFrom === 'kay')!;
    expect(theirs).toMatchObject({ landOnBase: true, base: '/main' });
    expect(theirs.branch).toBeUndefined();
    expect(bob.calls.filter((c) => verb(c) === 'shelveset apply').at(-1)).toMatchObject({ cwd: theirs.path, args: ['shelveset', 'apply', 'sh:23', '--dontcheckout'] });
    expect(bob.mgr.loadHistory<{ text: string }>(theirs.id).some((l) => /Stayed with kay: \.env/.test(l.text))).toBe(true);
    expect(envCopy).not.toHaveBeenCalled();
    // Nothing was checked in or undone on kay's side.
    expect(kay.calls.some((c) => ['checkin', 'undo'].includes(c.args[0]!))).toBe(false);
    for (const n of Object.values(nodes)) n.stop();
  });
});

describe('continuing a Plastic task on another computer', () => {
  it('sends the branch via its server and takes it only when the server has it', async () => {
    const { cm, calls } = fakeCm((args) => (args[0] === 'find' ? '/main/beluga-jump\n/main/beluga-other\n' : ''));
    expect(await sendBranches('/p/game', ['/main/beluga-jump'], cm)).toEqual({ branches: ['/main/beluga-jump'], via: 'origin' });
    expect(calls).toEqual([]);
    expect(await takeBranches('/p/game', { branches: ['/main/beluga-jump'], via: 'origin' }, { cm })).toEqual([]);
    expect(calls[0]!.args.slice(0, 3)).toEqual(['find', 'branch', "where parent='br:/main'"]);
    await expect(takeBranches('/p/game', { branches: ['/main/beluga-gone'], via: 'origin' }, { cm })).rejects.toThrow(/doesn’t have \/main\/beluga-gone/);
    await expect(takeBranches('/p/game', { branches: ['/main/beluga-jump'], via: 'bundle', bundle: '' }, { cm })).rejects.toThrow(/from its server/);
  });
  it('asks for the check-in first when the task has changes not checked in, and checks them in only when told', async () => {
    const said: Array<[string, unknown[]]> = [];
    const caller = (origin: string) => ({
      call: async (method: string, ...args: unknown[]) => {
        said.push([method, args]);
        if (method === 'workspaces.moveCheck') return { name: 'jump', branch: '/main/beluga-jump', dirty: ['scripts/player.gd'], busy: false, project: { name: 'game', origin } };
        if (method === 'workspaces.movePack') return { token: 't', chunks: 0 };
        if (method === 'workspaces.moveLand') return 'ws-there';
        return undefined;
      },
    });
    const go = (origin: string, commit?: boolean) => continueOn({ from: caller(origin), to: caller(origin), workspaceId: 'w1', fromPlace: { name: 'This PC' }, toPlace: { id: 'd2id', name: 'd2' }, hereAs: 'desk', projectThere: async () => 'p2', ...(commit ? { commit } : {}) });
    const asked = await go(`plastic:${REP}`).catch((e: unknown) => e);
    expect(asked).toBeInstanceOf(MoveAsk);
    expect(asked).toMatchObject({ kind: 'checkin', items: ['scripts/player.gd'] });
    expect((asked as Error).message).toMatch(/not checked in \(scripts\/player\.gd\)\. Check them in on \/main\/beluga-jump, then continue on d2\?/);
    expect(said.map(([m]) => m)).toEqual(['workspaces.moveCheck']);
    said.length = 0;
    expect(await go(`plastic:${REP}`, true)).toBe('ws-there');
    expect(said.find(([m]) => m === 'workspaces.movePack')![1][1]).toMatchObject({ commit: true });
    // The other computer is told this one's name, never "This PC".
    expect(said.find(([m]) => m === 'workspaces.moveLand')![1][2]).toBe('desk');
    expect(said.find(([m]) => m === 'workspaces.moveDone')![1][1]).toBe('d2');
    // A git task's changes go along as they are (BLG-1413): nothing to ask.
    said.length = 0;
    expect(await go('https://example.com/game.git')).toBe('ws-there');
  });
  it('a task that comes back to a computer it once left keeps its name; only its folder may get a number (B22-72)', async () => {
    const d = await computer('back');
    const task = await d.mgr.createWorktree(d.project().id, 'Jump');
    expect(task.name).toBe('jump');
    d.mgr.markContinuedOn(task.id, 'd2');
    await d.mgr.archive(task.id);
    // There and back: the same branch lands here again, under the name it had.
    const back = await d.mgr.createWorktreeOn(d.project().id, 'jump', task.branch!, { continuedFrom: 'd2' });
    expect(back).toMatchObject({ name: 'jump', branch: task.branch });
    // Another task's name is still its own.
    const other = await d.mgr.createWorktreeOn(d.project().id, 'jump', '/main/beluga-other', { continuedFrom: 'd2' });
    expect(other.name).toBe('jump-2');
  });
  it('a task folder a stop left before its record was saved goes at the next start, with its workspace (B22-71)', async () => {
    const d = await computer('stopped');
    const task = await d.mgr.createWorktree(d.project().id, 'kept');
    // Stopped after cm made the workspace, before the record: the next Beluga finds the folder in its list.
    const parent = path.dirname(task.path);
    const orphan = path.join(parent, 'jump');
    mkdirSync(path.join(orphan, '.plastic'), { recursive: true });
    const list = path.join(d.base, 'home', 'unfinished-folders.json');
    writeFileSync(list, JSON.stringify([orphan, task.path, path.join(parent, 'never-made')]));
    const next = new WorkspaceManager(new WorkspaceStore(path.join(d.base, 'home')));
    next.cm = d.cm;
    await next.refresh();
    await waitFor(() => !existsSync(orphan) && readFileSync(list, 'utf8') === '[]');
    expect(d.calls.some((c) => c.args[0] === 'workspace' && c.args[1] === 'delete' && c.args[2] === orphan)).toBe(true);
    // A task with its record is never touched.
    expect(existsSync(task.path)).toBe(true);
    expect(next.find(task.id)).toBeDefined();
  });
});

