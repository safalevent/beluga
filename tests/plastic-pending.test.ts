import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLASTIC_PENDING_REASON, denyReason, runsTaskCm } from '../src/agent/policy.js';
import { buildPlasticTaskAppend } from '../src/agent/prompt.js';
import { branchState } from '../src/core/branch-state.js';
import { Store, initialState } from '../src/core/store.js';
import { type WorkspaceController, pendingBackWords } from '../src/core/workspace-controller.js';
import { WorktreeMover } from '../src/core/worktree-move.js';
import { API } from '../src/ipc/api.js';
import { continueOn } from '../src/machines/move.js';
import { POINTS_KEPT, WorkspaceManager } from '../src/workspaces/manager.js';
import { type TurnSteps, agentChanges, attribute, bringMainEditsIn, changedFiles, landPending, mainSnapshot, noteTurnStep, ownerEditsIn } from '../src/workspaces/plastic-pending.js';
import { landingWords } from '../src/core/land-on-base.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { fakeCm, verb } from './fake-cm.js';

/**
 * Pending changes mode (docs/plastic.md): a Plastic task with no branch, whose agent works in the
 * project's main folder itself (B22-41). Nothing reaches the server unless the owner checks in.
 * Older tasks with a folder of their own (legacy) copy their work in: their landing is tested on a
 * plain folder (`folder`).
 */

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

const REP = 'Cloud Repositories/game@team@example.com';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake Plastic: each folder's changeset and pending list (set by the test, as cm status would say it), and the branch's head. */
function plastic() {
  const at = new Map<string, number>();
  const pending = new Map<string, Array<readonly [code: string, rel: string]>>();
  const diffs = new Map<string, string[]>();
  /** Whole cm status lines for a folder, for the ones `pending` can't say (a move). */
  const status = new Map<string, string[]>();
  const server = { head: 7 };
  /** What Plastic has for a file (its full path): cm ls gives its MD5. */
  const kept = new Map<string, string>();
  /** What `cm cat serverpath:/<rel>#cs:…` prints, by rel. */
  const served = new Map<string, string>();
  /** What `cm history` prints for a file, by rel. */
  const history = new Map<string, string[]>();
  /** Files checked out (CO) by full path. */
  const out = new Set<string>();
  /** What `cm shelveset apply` lays in a folder (the test says). */
  const shelve = { apply: (_cwd: string): void => undefined };
  const fake = fakeCm((args, cwd) => {
    const cs = at.get(cwd) ?? 7;
    // cm add, a shelve and undocheckout --keepchanges turn the named files' codes (as cm 11 does).
    const named = (fake.calls.at(-1)?.input ?? '').split('\n');
    const turn = (map: Record<string, string>): void => void pending.set(cwd, (pending.get(cwd) ?? []).map(([code, rel]) => [named.includes(path.join(cwd, rel)) ? (map[code] ?? code) : code, rel] as const));
    if (args[0] === 'add') turn({ PR: 'AD' });
    if (args[0] === 'undocheckout') turn({ AD: 'PR', CO: 'CH' });
    if (args[0] === 'shelveset' && args[1] === 'create') {
      turn({ CH: 'CO' });
      return `sh:12@${REP}\n`;
    }
    if (args[0] === 'shelveset' && args[1] === 'apply') shelve.apply(cwd);
    if (args[0] === 'history') return (history.get(path.relative(cwd, args[1]!).split(path.sep).join('/')) ?? []).join('\n');
    if (args[0] === 'cat') return served.get(args[1]!.replace(/^serverpath:\//, '').split('#')[0]!);
    if (args[0] === 'status' && args[1] === '--header') return `/main@${REP} (cs:${cs} - ${cs === server.head ? 'head' : `head:${server.head}`})\n`;
    if (args[0] === 'status') return [...(pending.get(cwd) ?? []).map(([code, rel]) => `${code} ${path.join(cwd, rel)} False NO_MERGES`), ...(status.get(cwd) ?? [])].join('\n');
    if (args[0] === 'workspace' && args[1] === 'create') {
      mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      at.set(args[3]!, server.head);
    }
    if (args[0] === 'ls') {
      const asked = (fake.calls.at(-1)?.input ?? '').split('\n');
      // A checked-out file has no revision: cm gives the hash of what is on disk (checked with cm 11).
      return asked.filter((f) => kept.has(f) || out.has(f)).map((f) => (out.has(f) ? `-1|${createHash('md5').update(readFileSync(f)).digest('base64')}|${f}` : `7|${createHash('md5').update(kept.get(f)!).digest('base64')}|${f}`)).join('\n');
    }
    if (args[0] === 'diff') return (diffs.get(`${args[1]} ${args[2]}`) ?? []).join('\n');
    if (args[0] === 'find' && args[1] === 'changeset') return `${server.head}\n`;
    if (args[0] === 'update') at.set(cwd, server.head);
    // cm undo of some files: each back to what Plastic has (`kept`), no longer pending; of everything: nothing pending.
    if (args[0] === 'undo' && args.includes('-')) {
      const undone = (fake.calls.at(-1)?.input ?? '').split('\n');
      for (const f of undone) if (kept.has(f)) writeFileSync(f, kept.get(f)!);
      pending.set(cwd, (pending.get(cwd) ?? []).filter(([, rel]) => !undone.includes(path.join(cwd, rel))));
    } else if (args[0] === 'undo') pending.set(cwd, []);
    // cm remove deletes the file and keeps the delete as a pending change.
    if (args[0] === 'remove') for (const f of (fake.calls.at(-1)?.input ?? '').split('\n')) rmSync(f, { force: true });
    if (args[0] === 'checkin') {
      const sent = (fake.calls.at(-1)?.input ?? '').split('\n');
      pending.set(cwd, (pending.get(cwd) ?? []).filter(([, rel]) => !sent.includes(path.join(cwd, rel))));
      at.set(cwd, ++server.head);
      return `Created changeset cs:${server.head}@br:/main@${REP}\n`;
    }
    return '';
  });
  return { ...fake, at, pending, diffs, status, server, kept, served, history, out, shelve };
}

async function project() {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-pending-')));
  dirs.push(base);
  const root = path.join(base, 'code', 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');
  writeFileSync(path.join(root, 'Enemy.cs'), 'class Enemy {}\n');
  const p = plastic();
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(store);
  mgr.cm = p.cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  mgr.addProject(root);
  await mgr.refresh();
  const id = mgr.list.find((x) => x.root === root)!.id;
  /** A task in the mode: it works in the main folder itself. */
  const task = (name: string) => mgr.createWorktree(id, name, undefined, { pendingMode: true });
  /** An older task's own folder (legacy), on the main folder's changeset, holding what the main folder holds. */
  const folder = (name: string): { readonly path: string } => {
    const dir = path.join(base, 'tasks', name);
    mkdirSync(path.join(dir, '.plastic'), { recursive: true });
    for (const f of ['Main.cs', 'Enemy.cs']) writeFileSync(path.join(dir, f), readFileSync(path.join(root, f)));
    return { path: dir };
  };
  /** The agent changed a file in its folder (the main folder, or a legacy task's), and cm status there says so. */
  const agentWrites = (dir: string, rel: string, text: string, code = 'CH'): void => {
    writeFileSync(path.join(dir, rel), text);
    p.pending.set(dir, [...(p.pending.get(dir) ?? []).filter(([, r]) => r !== rel), [code, rel]]);
    // Its Write step, as the agent host passes it on (only a main-folder task in its turn keeps it).
    for (const w of mgr.list.find((x) => x.id === id)!.workspaces) mgr.noteMainStep(w.id, { id: `w-${rel}`, tool: 'Write', status: 'done', input: { file_path: path.join(dir, rel) }, startedAt: Date.now() });
  };
  const live = (wsId: string) => mgr.list.find((x) => x.id === id)!.workspaces.find((w) => w.id === wsId)!;
  const steps = (wsId: string): string[] => branchState({ projects: mgr.list, gh: true, prs: {}, conflicts: {} }, live(wsId))!.steps.map((s) => s.id);
  return { ...p, mgr, root, id, task, folder, agentWrites, live, steps, home: path.join(base, 'home') };
}

const toServer = (calls: ReturnType<typeof plastic>['calls']): string[] => calls.map((c) => verb(c)).filter((v) => /^(checkin|ci|branch|merge|shelve|shelveset|codereview)\b/.test(v));

/** Continue On between two managers, each with its own Beluga home, as the app runs it (machines/move.ts). */
function mover(m: WorkspaceManager) {
  const s = new Store(initialState('room'));
  const publish = (): void => void s.dispatch({ type: 'projects', projects: m.list });
  publish();
  const controller = { manager: m, refresh: async () => (await m.refresh(), publish()), archive: async (id: string) => (await m.archive(id), publish(), true) } as unknown as WorkspaceController;
  const w = new WorktreeMover({ store: s, controller });
  const fns: Record<string, (...a: unknown[]) => unknown> = { 'workspaces.moveCheck': w.check, 'workspaces.movePack': w.packOut, 'workspaces.moveChunk': w.chunk, 'workspaces.moveReceive': w.receive, 'workspaces.moveLand': w.landIn, 'workspaces.moveDone': w.done, 'workspaces.moveUndo': w.undo } as never;
  return { call: async (method: string, ...args: unknown[]) => fns[method]!.apply(w, API[method as keyof typeof API].args.parse(args) as unknown[]) };
}

describe('a Plastic task in pending changes mode', () => {
  it('works in the main folder itself: no workspace or branch, its files by hash per turn, Check In… by path, Archive and Delete leave the files', async () => {
    const t = await project();
    // The owner has a pending change of their own before the task starts.
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.pending.set(t.root, [['PR', 'Notes.txt']]);
    const ws = await t.task('Jump higher');
    expect(ws.path).toBe(t.root);
    expect(ws.branch).toBeUndefined();
    expect(ws).toMatchObject({ base: '/main', plasticTask: { rep: REP, baseCs: 7, pendingMode: { laid: {} } } });
    expect(t.calls.filter((c) => /^(workspace|branch|switch|update)\b/.test(verb(c)))).toEqual([]);

    // A turn: the agent changes Main.cs and adds Jump.cs. Its end says which files are its; the owner's Notes.txt isn't.
    await t.mgr.beginMainTurn(ws.id);
    t.agentWrites(t.root, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(t.root, 'Jump.cs', 'class Jump {}\n', 'PR');
    expect(await t.mgr.land(ws.id, 'unused')).toEqual({ ok: true, landed: 0, pending: true });
    expect(Object.keys(t.live(ws.id).plasticTask!.pendingMode!.laid).sort()).toEqual(['Jump.cs', 'Main.cs']);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 2 });
    expect(t.steps(ws.id)).toEqual(['checkin_pending', 'archive', 'delete']);
    expect((await t.mgr.review(ws.id)).files.map((f) => f.path).sort()).toEqual(['Jump.cs', 'Main.cs']);

    // The owner changes Main.cs afterwards: it is theirs again, by its content.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { /* mine */ }\n');
    // Seen by the open task's folder watch (refreshWorkspace of the main folder, which holds the task too), with no full refresh.
    expect(await t.mgr.refreshWorkspace(t.root)).toBe(true);
    expect(t.live(ws.id).status).toMatchObject({ changed: 1 });
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 1 });

    // Check In… takes the task's file only, by path: the owner's stay pending. None of its files pending any more: done.
    // Its check-in message (B22-111): the agent's replaces the agent's; the owner's unsent text stays beside a newer one; a check-in clears it.
    t.mgr.setCheckinDraft(ws.id, 'Add a jump', 'agent');
    t.mgr.setCheckinDraft(ws.id, 'Add a jump and a Jump class', 'agent');
    t.mgr.setCheckinDraft(ws.id, 'JMP-1 Add a jump', 'owner');
    t.mgr.setCheckinDraft(ws.id, 'Add a higher jump', 'agent');
    expect(t.live(ws.id).checkinDraft).toEqual({ agent: 'Add a higher jump', mine: 'JMP-1 Add a jump', newer: true });
    expect(await t.mgr.checkInPending(ws.id, 'Jump higher')).toMatchObject({ checkedIn: ['Jump.cs'] });
    expect(t.live(ws.id).checkinDraft).toBeUndefined();
    expect(t.pending.get(t.root)).toEqual([['PR', 'Notes.txt'], ['CH', 'Main.cs']]);
    expect(t.live(ws.id).status).toMatchObject({ changed: 0, landed: true });
    expect(toServer(t.calls)).toEqual(['checkin -']);

    // Fork, Archive, Restore and Delete take the conversation only: the main folder's files stay, and cm makes or closes nothing.
    const fork = await t.mgr.fork(ws.id, 'Again');
    expect(fork).toMatchObject({ path: t.root, plasticTask: { pendingMode: { laid: {} } } });
    const before = t.calls.length;
    await t.mgr.archive(ws.id);
    await t.mgr.restore(ws.id);
    await t.mgr.remove(ws.id);
    await t.mgr.remove(fork.id);
    expect(t.calls.slice(before).filter((c) => !/^status\b/.test(verb(c)) && c.args[0] !== 'ls')).toEqual([]);
    expect(['Notes.txt', 'Main.cs', 'Jump.cs'].map((f) => existsSync(path.join(t.root, f)))).toEqual([true, true, true]);
  });

  it('marks a file the task changed while it held the owner’s own pending edits, until it is no longer the task’s as a turn begins (B22-48)', () => {
    const before = { 'Main.cs': 'owner', 'Notes.txt': 'n' };
    const after = { 'Main.cs': 'task1', 'Notes.txt': 'n', 'Jump.cs': 'j' };
    expect(ownerEditsIn([], {}, before, after)).toEqual(['Main.cs']);
    // Its next turn changes it again: the owner's edits are still in it.
    expect(ownerEditsIn(['Main.cs'], { 'Main.cs': 'task1', 'Jump.cs': 'j' }, after, { ...after, 'Main.cs': 'task2' })).toEqual(['Main.cs']);
    // Checked in between turns (not pending as the turn begins): a change then has none of theirs.
    expect(ownerEditsIn(['Main.cs'], { 'Main.cs': 'task1' }, {}, { 'Main.cs': 'task3' })).toEqual([]);
  });

  it('counts a file changed in a turn as the task’s only when its agent wrote it: the owner’s edits and an Update’s files stay theirs (B22-57)', () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-turn-')));
    dirs.push(root);
    const at = 1_700_000_000_000;
    const sha = (text: string): string => createHash('sha1').update(text).digest('hex');
    const put = (rel: string, text: string, time: number): void => {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), text);
      utimesSync(path.join(root, rel), time / 1000, time / 1000);
    };
    let turn: TurnSteps = {};
    const step = (s: Parameters<typeof noteTurnStep>[3]): void => void (turn = noteTurnStep(turn, root, root, s) ?? turn);
    // Its Edit tool writes Edit.cs and Both.cs; a script its shell runs writes Gen.cs; its cm add names a folder.
    put('Edit.cs', 'e', at + 1000);
    step({ id: 'e', tool: 'Edit', status: 'done', input: { file_path: path.join(root, 'Edit.cs') }, startedAt: at + 900 });
    put('Both.cs', 'b', at + 1000);
    step({ id: 'b', tool: 'Edit', status: 'done', input: { file_path: 'Both.cs' }, startedAt: at + 900 });
    step({ id: 'sh', tool: 'Bash', status: 'running', input: { command: 'python gen.py' }, startedAt: at + 5000 });
    put('Gen.cs', 'g', at + 6000);
    step({ id: 'sh', tool: 'Bash', status: 'done', input: { command: 'python gen.py' }, startedAt: at + 5000, endedAt: at + 8000 });
    put('Art/x.png', 'x', at - 100_000);
    step({ id: 'add', tool: 'Bash', status: 'done', input: { command: 'cd . && cm add -R "Art"' }, startedAt: at + 9000, endedAt: at + 9100 });
    // A command that only reads or waits opens no window.
    step({ id: 'ls', tool: 'Bash', status: 'done', input: { command: 'ls -la' }, startedAt: at + 20_000, endedAt: at + 40_000 });
    step({ id: 'wait', tool: 'Bash', status: 'done', input: { command: 'python -c "import time; time.sleep(30)"' }, startedAt: at + 20_000, endedAt: at + 40_000 });
    // Meanwhile the owner edits their pending Mine.txt and Both.cs after the agent did, and an Update from Plastic merges into Upd.cs.
    put('Mine.txt', 'mine2', at + 30_000);
    put('Both.cs', 'b+mine', at + 30_000);
    put('Upd.cs', 'merged', at + 31_000);
    const before = { 'Mine.txt': sha('mine1'), 'Upd.cs': sha('upd') };
    const after = Object.fromEntries(Object.entries({ 'Edit.cs': 'e', 'Both.cs': 'b+mine', 'Gen.cs': 'g', 'Art/x.png': 'x', 'Mine.txt': 'mine2', 'Upd.cs': 'merged' }).map(([rel, text]) => [rel, sha(text)]));
    const by = agentChanges(root, before, after, turn, at + 50_000);
    expect([...by.mine].sort()).toEqual(['Art/x.png', 'Both.cs', 'Edit.cs', 'Gen.cs']);
    expect(Object.keys(attribute({}, before, after, (rel) => by.mine.has(rel))).sort()).toEqual(['Art/x.png', 'Both.cs', 'Edit.cs', 'Gen.cs']);
    // Both.cs is the task's, with the owner's edit in it: Check In… says so.
    expect(ownerEditsIn([], {}, before, after, by)).toEqual(['Both.cs']);
    // The turn's end says what it decided (B22-74): what stayed the owner's, and what only a shell run's time made the task's.
    expect([by.yours, by.byShell]).toEqual([['Mine.txt', 'Upd.cs'], ['Gen.cs']]);
    expect(landingWords({ ok: true, landed: 0, pending: true, yours: by.yours, byShell: by.byShell }, '/main', true, true)?.text).toMatch(/Stayed yours: Mine\.txt, Upd\.cs.*Counted as this task’s: Gen\.cs/);
  });

  it('keeps a background shell’s window open after its step returned, to the turn’s end (B22-74)', () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-turn-')));
    dirs.push(root);
    const at = 1_700_000_000_000;
    const sha = (text: string): string => createHash('sha1').update(text).digest('hex');
    // `npm run watch` in the background: its step returns at once, the shell writes Out.js 20 s later.
    const turn = noteTurnStep({}, root, root, { id: 'bg', tool: 'Bash', status: 'done', input: { command: 'npm run watch', run_in_background: true }, startedAt: at, endedAt: at + 100 })!;
    writeFileSync(path.join(root, 'Out.js'), 'built');
    utimesSync(path.join(root, 'Out.js'), (at + 20_000) / 1000, (at + 20_000) / 1000);
    const by = agentChanges(root, {}, { 'Out.js': sha('built') }, turn, at + 30_000);
    expect([...by.mine]).toEqual(['Out.js']);
    // The same command in the foreground: a write after its end is someone else's.
    const fg = noteTurnStep({}, root, root, { id: 'fg', tool: 'Bash', status: 'done', input: { command: 'npm run watch' }, startedAt: at, endedAt: at + 100 })!;
    expect(agentChanges(root, {}, { 'Out.js': sha('built') }, fg, at + 30_000).yours).toEqual(['Out.js']);
  });

  it('refuses a file the owner moved away in the main folder, never writing it back at the old path (B22-11)', async () => {
    const t = await project();
    const ws = t.folder('Tune the enemy');
    mkdirSync(path.join(t.root, 'Old'));
    renameSync(path.join(t.root, 'Enemy.cs'), path.join(t.root, 'Old', 'Enemy.cs'));
    t.status.set(t.root, [`MV 100% ${path.join(t.root, 'Enemy.cs')} ${path.join(t.root, 'Old', 'Enemy.cs')} False NO_MERGES`]);
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');
    expect(await landPending(t.cm, { root: t.root, dir: ws.path, laid: {} })).toEqual({ ok: false, reason: 'dirty', files: ['Enemy.cs'] });
    expect(existsSync(path.join(t.root, 'Enemy.cs'))).toBe(false);
    await expect(bringMainEditsIn(t.cm, { root: t.root, dir: ws.path, rep: REP, name: 'Tune the enemy', laid: {} })).rejects.toThrow(/Enemy\.cs was added, moved or deleted/);
  });

  it('counts an owner’s checked-out file (CO) as pending, so the owner’s content is never taken for Plastic’s (B22-11)', async () => {
    const t = await project();
    // After a switch that brought the owner's changes, cm lists the file as checked out, and cm ls gives the hash of what is on disk.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { /* mine */ }\n');
    t.kept.set(path.join(t.root, 'Main.cs'), 'class Main {}\n');
    t.out.add(path.join(t.root, 'Main.cs'));
    t.pending.set(t.root, [['CO+RP', 'Main.cs']]);
    expect((await changedFiles(t.cm, t.root)).map((f) => f.path)).toEqual(['Main.cs']);
  });

  it('refuses a file that changed on the branch between the two folders, and takes back a change the agent took back', async () => {
    const t = await project();
    const ws = t.folder('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');
    // The main folder was updated to cs:9, where a teammate changed Enemy.cs.
    t.server.head = 9;
    t.at.set(t.root, 9);
    t.diffs.set('cs:7 cs:9', ['/Enemy.cs']);
    const laid = {};
    expect(await landPending(t.cm, { root: t.root, dir: ws.path, laid })).toEqual({ ok: false, reason: 'moved', files: ['Enemy.cs'], newer: 'main' });

    // The agent takes its Enemy.cs change back: only Main.cs lands. Then it takes that back too, and the main folder's file is undone.
    t.pending.set(ws.path, [['CH', 'Main.cs']]);
    const first = await landPending(t.cm, { root: t.root, dir: ws.path, laid });
    expect(first).toMatchObject({ ok: true, written: 1, total: 1 });
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    t.pending.set(ws.path, []);
    const second = await landPending(t.cm, { root: t.root, dir: ws.path, laid: first.ok ? first.laid : {} });
    expect(second).toEqual({ ok: true, written: 1, total: 0, laid: {} });
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo' && c.input === path.join(t.root, 'Main.cs'))).toBe(true);
  });

  // Checked with cm 11 (B2-82): a file only deleted on disk ("LD") comes back with the next cm update to a newer
  // changeset, so the delete was lost. A file removed through cm ("DE") stays removed.
  it('removes a file the task deleted through cm, a move’s old path too, and only deletes a file Plastic never had', async () => {
    const t = await project();
    const ws = t.folder('Drop the enemy');
    rmSync(path.join(ws.path, 'Enemy.cs'));
    mkdirSync(path.join(ws.path, 'Core'));
    renameSync(path.join(ws.path, 'Main.cs'), path.join(ws.path, 'Core', 'Main.cs'));
    t.pending.set(ws.path, [['DE', 'Enemy.cs']]);
    t.status.set(ws.path, [`CH+MV 100% ${path.join(ws.path, 'Main.cs')} ${path.join(ws.path, 'Core', 'Main.cs')} False NO_MERGES`]);
    const landed = await landPending(t.cm, { root: t.root, dir: ws.path, laid: {} });
    expect(landed).toMatchObject({ ok: true, laid: { 'Enemy.cs': 'gone', 'Main.cs': 'gone' } });
    const removed = t.calls.filter((c) => c.cwd === t.root && c.args[0] === 'remove').flatMap((c) => (c.input ?? '').split('\n'));
    expect(removed.sort()).toEqual([path.join(t.root, 'Enemy.cs'), path.join(t.root, 'Main.cs')].sort());
    expect(existsSync(path.join(t.root, 'Core', 'Main.cs'))).toBe(true);
  });

  // Checked with cm 11: a file written back to its old content stays "CH" in cm status, and a new folder is a line of its own.
  it('takes back a file the agent wrote back to what Plastic has, and a new folder once its last file is gone', async () => {
    const t = await project();
    const ws = t.folder('Jump higher');
    mkdirSync(path.join(ws.path, 'New'));
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.pending.set(ws.path, [...t.pending.get(ws.path)!, ['PR', 'New']]);
    t.agentWrites(ws.path, path.join('New', 'Jump.cs'), 'class Jump {}\n', 'PR');
    const first = await landPending(t.cm, { root: t.root, dir: ws.path, laid: {} });
    expect(first).toMatchObject({ ok: true, total: 2 });
    expect(existsSync(path.join(t.root, 'New', 'Jump.cs'))).toBe(true);
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'New'], ['PR', path.join('New', 'Jump.cs')]]);

    for (const dir of [t.root, ws.path]) t.kept.set(path.join(dir, 'Main.cs'), 'class Main {}\n');
    writeFileSync(path.join(ws.path, 'Main.cs'), 'class Main {}\n');
    rmSync(path.join(ws.path, 'New'), { recursive: true });
    t.pending.set(ws.path, [['CH', 'Main.cs']]);
    expect(await landPending(t.cm, { root: t.root, dir: ws.path, laid: first.ok ? first.laid : {} })).toEqual({ ok: true, written: 2, total: 0, laid: {} });
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo' && c.input === path.join(t.root, 'Main.cs'))).toBe(true);
    expect(existsSync(path.join(t.root, 'New'))).toBe(false);
  });

  it('is the project’s default when set, except for a task that names a branch or goes straight to main', async () => {
    const t = await project();
    t.mgr.setPendingChanges(t.id, true);
    expect(t.mgr.list.find((p) => p.id === t.id)!.plastic).toMatchObject({ pendingChanges: true });
    expect((await t.mgr.createWorktree(t.id, 'One')).plasticTask?.pendingMode).toBeDefined();
    expect((await t.mgr.createWorktree(t.id, 'Two', undefined, { pendingMode: false })).branch).toBe('/main/beluga-two');
    const three = await t.mgr.createWorktree(t.id, 'Three', undefined, { landOnBase: true });
    expect(three.plasticTask?.pendingMode).toBeUndefined();
    expect(three.branch).toBeUndefined();
  });

  it('goes straight to the worked-on branch with no branch of its own: its work is checked in there, and other tasks still get a branch (B2-171)', async () => {
    const t = await project();
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { landOnBase: true, copy: 'full' });
    expect(ws).toMatchObject({ landOnBase: true, base: '/main' });
    expect(ws.branch).toBeUndefined();
    expect(toServer(t.calls)).toEqual([]);
    // Work on a Branch moves it onto one of its own (B22-102).
    expect(t.steps(ws.id)).toContain('land_off');
    // Its folder is a workspace on the branch itself.
    expect(t.calls.some((c) => c.cwd === ws.path && verb(c) === 'switch br:/main')).toBe(true);

    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.mgr.setCheckinDraft(ws.id, 'Let the player jump', 'agent');
    expect(await t.mgr.land(ws.id, 'Jump higher')).toMatchObject({ ok: true, landed: 1 });
    // Checked in from its own folder, on /main, with its agent's message (B22-111): nothing branched or merged.
    expect(toServer(t.calls)).toEqual(['checkin --all']);
    expect(t.calls.find((c) => c.args[0] === 'checkin')).toMatchObject({ cwd: ws.path, args: expect.arrayContaining(['-c=Let the player jump']) });
    expect(t.live(ws.id).checkinDraft).toBeUndefined();
    // Archive and Delete never touch a branch: it has none.
    await t.mgr.remove(ws.id);
    expect(toServer(t.calls)).toEqual(['checkin --all']);

    // Another mode still makes its branch.
    expect((await t.mgr.createWorktree(t.id, 'Run faster')).branch).toBe('/main/beluga-run-faster');
  });

  it('going straight to its branch, a check-in made there meanwhile is a conflict solved in its folder first, then it lands (B2-171)', async () => {
    const t = await project();
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { landOnBase: true, copy: 'full' });
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.server.head++;
    expect(await t.mgr.land(ws.id, 'Jump higher')).toMatchObject({ ok: false, reason: 'conflict' });
    expect(toServer(t.calls)).toEqual([]);
    // Its folder comes up to the branch, its pending work kept over it; nothing checked in yet.
    expect(await t.mgr.bringParentIn(ws.id)).toEqual([]);
    expect(t.at.get(ws.path)).toBe(t.server.head);
    expect(toServer(t.calls)).toEqual([]);
    expect(await t.mgr.land(ws.id, 'Jump higher')).toMatchObject({ ok: true, landed: 1 });
    expect(toServer(t.calls)).toEqual(['checkin --all']);
  });
});

describe('Check In… of a main-folder task while a teammate checked in on its branch (B22-58)', () => {
  /**
   * The main folder on cs:7, a teammate's cs:9 on /main changed `files` (cm cat answers per changeset).
   * The owner has Enemy.cs pending; the task's turn wrote Main.cs. `pinned`: the main folder is on
   * cs:7 itself, not on /main (cm update there goes to /main, checked with cm 11).
   */
  async function behind(files: Record<string, { readonly base: string; readonly theirs: string }>, mine: { readonly main: string; readonly enemy: string }, pinned = false) {
    const t = await project();
    writeFileSync(path.join(t.root, 'Enemy.cs'), mine.enemy);
    t.pending.set(t.root, [['CH', 'Enemy.cs']]);
    const ws = await t.task('Jump higher');
    await t.mgr.beginMainTurn(ws.id);
    t.agentWrites(t.root, 'Main.cs', mine.main);
    await t.mgr.land(ws.id, 'unused');
    t.server.head = 9;
    t.diffs.set('cs:7 cs:9', Object.keys(files).map((rel) => `/${rel}`));
    const fake = t.cm;
    let undone: string[] = [];
    t.mgr.cm = async (cwd, args, input) => {
      const cat = args[0] === 'cat' ? /^serverpath:\/(.+)#cs:(\d+)@/.exec(args[1]!) : null;
      if (cat && files[cat[1]!]) return cat[2] === '7' ? files[cat[1]!]!.base : files[cat[1]!]!.theirs;
      const at = t.at.get(cwd) ?? 7;
      if (pinned && args[0] === 'status' && args[1] === '--header' && at !== t.server.head) return `cs:${at}@${REP} (head:${t.server.head})\n`;
      if (args[0] === 'find' && args.includes('--format={branch}')) return '/main\n';
      if (args[0] === 'undo' && input) undone = input.split('\n');
      const out = await fake(cwd, args, input);
      // Written back over the update, a file is pending again (cm status reads the disk).
      if (args[0] === 'update') t.pending.set(cwd, [...(t.pending.get(cwd) ?? []), ...undone.map((f) => ['CH', path.relative(cwd, f)] as const)]);
      return out;
    };
    const read = (rel: string): string => readFileSync(path.join(t.root, rel), 'utf8');
    return { ...t, ws, read };
  }

  it('merges the task’s file and the owner’s on other lines, updates, checks in the task’s file only and names the owner’s', async () => {
    const t = await behind({ 'Main.cs': { base: 'a\nb\nc\n', theirs: 'a\nb\nC\n' }, 'Enemy.cs': { base: 'x\ny\nz\n', theirs: 'x\ny\nZ\n' } }, { main: 'A\nb\nc\n', enemy: 'X\ny\nz\n' });
    const out = await t.mgr.checkInPending(t.ws.id, 'Jump higher');
    expect(out).toMatchObject({ checkedIn: ['Main.cs'], branch: '/main', yours: ['Enemy.cs'] });
    expect([...(out.merged ?? [])].sort()).toEqual(['Enemy.cs', 'Main.cs']);
    expect([t.read('Main.cs'), t.read('Enemy.cs')]).toEqual(['A\nb\nC\n', 'X\ny\nZ\n']);
    expect(t.calls.filter((c) => c.args[0] === 'update').map((c) => c.args)).toEqual([['update', '--dontmerge']]);
    expect(toServer(t.calls)).toEqual(['checkin -']);
    expect(t.pending.get(t.root)!.map(([, rel]) => rel)).toEqual(['Enemy.cs']);
  });

  it('names no owner’s file the server changed and put back as merged: it is neither the task’s nor changed (B22-24 R3b)', async () => {
    const t = await behind({ 'Main.cs': { base: 'a\nb\nc\n', theirs: 'a\nb\nC\n' }, 'Enemy.cs': { base: 'x\ny\nz\n', theirs: 'x\ny\nz\n' } }, { main: 'A\nb\nc\n', enemy: 'X\ny\nz\n' });
    const out = await t.mgr.checkInPending(t.ws.id, 'Jump higher');
    expect(out).toMatchObject({ checkedIn: ['Main.cs'], merged: ['Main.cs'] });
    expect(out.yours).toBeUndefined();
    expect(t.read('Enemy.cs')).toBe('X\ny\nz\n');
  });

  it('puts markers in a task file both changed on the same lines and checks nothing in until they are solved', async () => {
    const t = await behind({ 'Main.cs': { base: 'a\nb\n', theirs: 'THEIRS\nb\n' } }, { main: 'MINE\nb\n', enemy: 'class Enemy {}\n' });
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher')).toMatchObject({ checkedIn: [], conflicts: ['Main.cs'] });
    expect(t.read('Main.cs')).toMatch(/^<<<<<<< yours\nMINE\n=======\nTHEIRS\n>>>>>>> Plastic\n/);
    expect(t.live(t.ws.id).plasticTask?.unsolved).toEqual(['Main.cs']);
    await expect(t.mgr.checkInPending(t.ws.id, 'Jump higher')).rejects.toThrow(/conflict markers/);
    expect(toServer(t.calls)).toEqual([]);
    // Its agent solves them in a turn: Check In… goes through on /main's newest.
    await t.mgr.beginMainTurn(t.ws.id);
    t.agentWrites(t.root, 'Main.cs', 'MINE AND THEIRS\nb\n');
    await t.mgr.land(t.ws.id, 'unused');
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher')).toMatchObject({ checkedIn: ['Main.cs'] });
    expect(toServer(t.calls)).toEqual(['checkin -']);
  });

  it('updates around the owner’s own file changed on the same lines: markers there, still pending, and the task’s file goes in (B22-62)', async () => {
    const t = await behind({ 'Main.cs': { base: 'a\nb\nc\n', theirs: 'a\nb\nC\n' }, 'Enemy.cs': { base: 'x\n', theirs: 'THEIRS\n' } }, { main: 'A\nb\nc\n', enemy: 'MINE\n' });
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher')).toMatchObject({ checkedIn: ['Main.cs'], yoursMarked: ['Enemy.cs'] });
    expect(t.read('Enemy.cs')).toMatch(/^<<<<<<< yours\nMINE\n=======\nTHEIRS\n>>>>>>> Plastic\n/);
    expect(t.live(t.ws.id).plasticTask?.unsolved).toBeUndefined();
    expect(t.calls.filter((c) => c.args[0] === 'update').map((c) => c.args)).toEqual([['update', '--dontmerge']]);
    expect(t.pending.get(t.root)!.map(([, rel]) => rel)).toContain('Enemy.cs');
  });

  it('changes nothing when the owner’s own file can’t be merged at all (deleted here), and offers no agent (B22-81)', async () => {
    const t = await behind({ 'Enemy.cs': { base: 'x\n', theirs: 'THEIRS\n' } }, { main: 'A\nb\nc\n', enemy: 'MINE\n' });
    t.pending.set(t.root, t.pending.get(t.root)!.map(([code, rel]) => (rel === 'Enemy.cs' ? ['DE', rel] : [code, rel])) as never);
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher')).toMatchObject({ checkedIn: [], stopped: { why: 'yours', message: expect.stringMatching(/Nothing changed.*\(Enemy\.cs\)/) } });
    expect(t.calls.filter((c) => ['undo', 'update'].includes(c.args[0]!))).toEqual([]);
    expect(toServer(t.calls)).toEqual([]);
  });

  it('Update from Plastic merges the owner’s own file changed on the same lines with markers, and keeps the owner’s binary whole (B22-62)', async () => {
    const t = await behind({ 'Enemy.cs': { base: 'x\n', theirs: 'THEIRS\n' } }, { main: 'A\nb\nc\n', enemy: 'MINE\n' });
    expect(await t.mgr.updateMainWithTasks(t.root)).toMatchObject({ kind: 'updated', merged: ['Enemy.cs'], conflicts: ['Enemy.cs'] });
    expect(t.read('Enemy.cs')).toMatch(/^<<<<<<< yours\nMINE\n=======\nTHEIRS\n>>>>>>> Plastic\n/);
    expect(t.calls.filter((c) => c.args[0] === 'update').map((c) => c.args)).toEqual([['update', '--dontmerge']]);
    const bin = await behind({ 'Enemy.cs': { base: 'E\0a', theirs: 'E\0theirs' } }, { main: 'A\nb\nc\n', enemy: 'E\0mine' });
    expect(await bin.mgr.updateMainWithTasks(bin.root)).toMatchObject({ kind: 'updated', whole: ['Enemy.cs'] });
    expect(bin.read('Enemy.cs')).toBe('E\0mine');
  });

  it('checks in a named new file while another pending file clashes with the server (B22-62, row X9)', async () => {
    const t = await behind({ 'Enemy.cs': { base: 'x\n', theirs: 'THEIRS\n' } }, { main: 'A\nb\nc\n', enemy: 'MINE\n' });
    writeFileSync(path.join(t.root, 'x9a.txt'), 'new\n');
    t.pending.set(t.root, [...t.pending.get(t.root)!, ['PR', 'x9a.txt']]);
    expect(await t.mgr.checkinMain(t.id, ['x9a.txt'], 'X9')).toMatchObject({ checkedIn: ['x9a.txt'] });
    expect(t.read('Enemy.cs')).toMatch(/^<<<<<<< yours/);
    // A named file left with markers is never checked in.
    const u = await behind({ 'Enemy.cs': { base: 'x\n', theirs: 'THEIRS\n' } }, { main: 'A\nb\nc\n', enemy: 'MINE\n' });
    await expect(u.mgr.checkinMain(u.id, ['Enemy.cs'], 'X9')).rejects.toThrow(/Enemy\.cs.*conflict markers/);
    expect(toServer(u.calls)).toEqual([]);
  });

  it('Update from Plastic switches a main folder on its branch’s newest changeset to that branch when nothing is pending (B22-62)', async () => {
    const t = await project();
    const fake = t.cm;
    t.mgr.cm = async (cwd, args, input) => {
      if (args[0] === 'status' && args[1] === '--header') return `cs:7@${REP} (head)\n`;
      if (args[0] === 'find' && args.includes('--format={branch}')) return '/main\n';
      return fake(cwd, args, input);
    };
    expect(await t.mgr.updateMainWithTasks(t.root)).toMatchObject({ kind: 'updated', branch: '/main' });
    expect(t.calls.filter((c) => c.args[0] === 'switch').map((c) => c.args)).toEqual([['switch', 'br:/main']]);
  });

  it('on an older changeset, merges the branch’s newest in only when asked, then checks in on the branch', async () => {
    const t = await behind({ 'Main.cs': { base: 'a\nb\nc\n', theirs: 'a\nb\nC\n' } }, { main: 'A\nb\nc\n', enemy: 'class Enemy {}\n' }, true);
    await expect(t.mgr.checkInPending(t.ws.id, 'Jump higher')).rejects.toThrow(/cs:7, not on a branch.*merge the newest \/main in/);
    expect(t.calls.some((c) => c.args[0] === 'update')).toBe(false);
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher', false, true)).toMatchObject({ checkedIn: ['Main.cs'], branch: '/main', merged: ['Main.cs'] });
    expect(t.read('Main.cs')).toBe('A\nb\nC\n');
    expect(toServer(t.calls)).toEqual(['checkin -']);
  });

  it('Update from Plastic merges a task’s file as Check In… does: markers on the same lines, and the file stays the task’s (B22-81)', async () => {
    const t = await behind({ 'Main.cs': { base: 'a\nb\n', theirs: 'THEIRS\nb\n' } }, { main: 'MINE\nb\n', enemy: 'class Enemy {}\n' });
    const up = await t.mgr.updateMainWithTasks(t.root);
    expect(up).toMatchObject({ kind: 'updated', tasks: [{ id: t.ws.id, conflicts: ['Main.cs'] }] });
    expect(t.read('Main.cs')).toMatch(/^<<<<<<< yours\nMINE\n=======\nTHEIRS\n>>>>>>> Plastic\n/);
    expect(t.live(t.ws.id).plasticTask?.unsolved).toEqual(['Main.cs']);
    // Its agent solves them: the file is still the task's, so Check In… takes it.
    await t.mgr.beginMainTurn(t.ws.id);
    t.agentWrites(t.root, 'Main.cs', 'MINE AND THEIRS\nb\n');
    await t.mgr.land(t.ws.id, 'unused');
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher')).toMatchObject({ checkedIn: ['Main.cs'] });
  });

  it('Update from Plastic with a clean merge leaves the task’s file the task’s (B22-81)', async () => {
    const t = await behind({ 'Main.cs': { base: 'a\nb\nc\n', theirs: 'a\nb\nC\n' } }, { main: 'A\nb\nc\n', enemy: 'class Enemy {}\n' });
    expect(await t.mgr.updateMainWithTasks(t.root)).toMatchObject({ kind: 'updated', merged: ['Main.cs'] });
    expect(t.read('Main.cs')).toBe('A\nb\nC\n');
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher')).toMatchObject({ checkedIn: ['Main.cs'] });
  });

  it('a task’s binary file changed on both sides stops Check In… with a side to pick, and the picked side goes in (B22-81)', async () => {
    const t = await behind({ 'Main.cs': { base: 'PNG\0a', theirs: 'PNG\0theirs' } }, { main: 'PNG\0mine', enemy: 'class Enemy {}\n' });
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher')).toMatchObject({ checkedIn: [], stopped: { why: 'sides', files: ['Main.cs'], message: expect.stringMatching(/Resolve Conflicts/) } });
    expect(t.calls.filter((c) => ['undo', 'update'].includes(c.args[0]!))).toEqual([]);
    // Resolve Conflicts… › Keep the task's: the update goes, the task's bytes stay, still the task's.
    expect(await t.mgr.bringParentIn(t.ws.id, { 'Main.cs': 'task' })).toEqual([]);
    expect(t.read('Main.cs')).toBe('PNG\0mine');
    expect(t.calls.filter((c) => c.args[0] === 'update').map((c) => c.args)).toEqual([['update', '--dontmerge']]);
    expect(await t.mgr.checkInPending(t.ws.id, 'Jump higher')).toMatchObject({ checkedIn: ['Main.cs'] });
  });
});

describe('Rewind Here on a task in pending changes mode', () => {
  it('puts back the task’s own files only, from Beluga’s copy; a file the owner changed since is kept and named', async () => {
    const t = await project();
    t.kept.set(path.join(t.root, 'Main.cs'), 'class Main {}\n');
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.pending.set(t.root, [['PR', 'Notes.txt']]);
    const read = (rel: string): string | undefined => (existsSync(path.join(t.root, rel)) ? readFileSync(path.join(t.root, rel), 'utf8') : undefined);
    const ws = await t.task('Jump higher');
    await t.mgr.markPoint(ws.id, 'req-1');
    t.agentWrites(t.root, 'Main.cs', 'class Main { int v1; }\n');
    await t.mgr.land(ws.id, 'unused');
    await t.mgr.markPoint(ws.id, 'req-2');
    t.agentWrites(t.root, 'Main.cs', 'class Main { int v2; }\n');
    t.agentWrites(t.root, 'Late.cs', 'class Late {}\n', 'PR');
    await t.mgr.land(ws.id, 'unused');

    expect(await t.mgr.rewindPendingTask(ws.id, 'req-2')).toEqual({ kind: 'done', left: [] });
    expect([read('Main.cs'), read('Late.cs'), read('Notes.txt')]).toEqual(['class Main { int v1; }\n', undefined, 'mine\n']);
    expect(Object.keys(t.live(ws.id).plasticTask!.pendingMode!.laid)).toEqual(['Main.cs']);

    // Back to before the task changed anything, after the owner changed Main.cs: theirs, so it stays and is named.
    t.pending.set(t.root, [['PR', 'Notes.txt'], ['CH', 'Main.cs']]);
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { /* mine */ }\n');
    const back = await t.mgr.rewindPendingTask(ws.id, 'req-1');
    expect(back).toEqual({ kind: 'done', left: [], kept: ['Main.cs'] });
    expect(read('Main.cs')).toBe('class Main { /* mine */ }\n');
    expect(pendingBackWords(back)).toContain('Main.cs');
    expect(t.calls.some((c) => c.args[0] === 'undo')).toBe(false);
    expect(toServer(t.calls)).toEqual([]);
  });

  it('leaves what may not be the task’s: a file only a shell command’s time made its, and one the branch changed since the copy', async () => {
    const t = await project();
    const read = (rel: string): string => readFileSync(path.join(t.root, rel), 'utf8');
    const ws = await t.task('Jump higher');
    await t.mgr.markPoint(ws.id, 'req-1');
    t.agentWrites(t.root, 'Main.cs', 'class Main { int v1; }\n');
    await t.mgr.land(ws.id, 'unused');
    await t.mgr.markPoint(ws.id, 'req-2');
    // The owner saves a new scene while the agent's build runs: its time alone counts it as the task's.
    t.mgr.noteMainStep(ws.id, { id: 'build', tool: 'Bash', status: 'done', input: { command: 'make build' }, startedAt: Date.now() - 1000, endedAt: Date.now() + 1000 });
    writeFileSync(path.join(t.root, 'Boss.unity'), 'my scene\n');
    t.agentWrites(t.root, 'Main.cs', 'class Main { int v2; }\n');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Boss.unity']]);
    await t.mgr.land(ws.id, 'unused');
    // Plastic's newer Main.cs came into the main folder meanwhile.
    t.at.set(t.root, 8);
    t.diffs.set('cs:7 cs:8', ['Main.cs']);

    const back = await t.mgr.rewindPendingTask(ws.id, 'req-2');
    expect(back).toMatchObject({ kind: 'done', kept: ['Boss.unity', 'Main.cs'] });
    expect([read('Boss.unity'), read('Main.cs')]).toEqual(['my scene\n', 'class Main { int v2; }\n']);
    expect(t.calls.some((c) => c.args[0] === 'undo')).toBe(false);
  });

  it('keeps the latest copies only, in Beluga’s own folder, and drops them with the task', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { int v1; }\n');
    for (let n = 1; n <= POINTS_KEPT + 2; n++) await t.mgr.markPoint(ws.id, `req-${n}`);
    const kept = path.join(t.home, 'pending-points', ws.id);
    const points = readdirSync(kept).filter((f) => f !== 'order.json');
    expect(points).toHaveLength(POINTS_KEPT);
    expect(points).not.toContain('req-1');
    expect(points).not.toContain('req-2');
    expect(points).toContain(`req-${POINTS_KEPT + 2}`);
    expect(existsSync(path.join(ws.path, '.beluga', 'pending-points'))).toBe(false);
    // Rewind Here to the newest message: its copy goes with it, so the next message's copy doesn't push out the oldest (B22-48).
    expect(await t.mgr.rewindPendingTask(ws.id, `req-${POINTS_KEPT + 2}`)).toMatchObject({ kind: 'done' });
    await t.mgr.markPoint(ws.id, 'req-new');
    expect(readdirSync(kept)).toContain('req-3');
    await t.mgr.remove(ws.id);
    expect(existsSync(kept)).toBe(false);
  });
});

describe('a task in pending changes mode continued on another computer', () => {
  it('goes as a shelve of its own files: yours and a secret stay, nothing here is undone or checked in, and there the shelve is applied, then deleted', async () => {
    const desk = await project();
    const laptop = await project();
    writeFileSync(path.join(desk.root, 'Notes.txt'), 'mine\n');
    desk.pending.set(desk.root, [['PR', 'Notes.txt']]);
    const ws = await desk.task('Jump higher');
    await desk.mgr.markPoint(ws.id, 'req-1');
    desk.agentWrites(desk.root, 'Main.cs', 'class Main { int v1; }\n');
    desk.agentWrites(desk.root, 'New.cs', 'class New {}\n', 'PR');
    desk.agentWrites(desk.root, '.env', 'KEY=1\n', 'PR');
    await desk.mgr.land(ws.id, 'unused');
    const before = desk.pending.get(desk.root);
    const bytes = (): string[] => ['Main.cs', 'New.cs', 'Notes.txt', '.env'].map((f) => readFileSync(path.join(desk.root, f), 'utf8'));
    const was = bytes();
    laptop.shelve.apply = (cwd) => {
      writeFileSync(path.join(cwd, 'Main.cs'), 'class Main { int v1; }\n');
      writeFileSync(path.join(cwd, 'New.cs'), 'class New {}\n');
      laptop.pending.set(cwd, [['CH', 'Main.cs'], ['CO+CP', 'New.cs']]);
    };
    const moved = await continueOn({ from: mover(desk.mgr), to: mover(laptop.mgr), workspaceId: ws.id, fromPlace: { name: 'desk' }, toPlace: { name: 'laptop' }, projectThere: async () => laptop.id, sleep: async () => undefined });

    // Here: only the task's paths are shelved (the new one added first), and every file's state and content is as it was.
    const names = (input?: string): string[] => (input ?? '').split('\n').map((f) => path.relative(desk.root, f));
    expect(names(desk.calls.find((c) => verb(c) === 'shelveset create')!.input)).toEqual(['Main.cs', 'New.cs']);
    expect(names(desk.calls.find((c) => c.args[0] === 'add')!.input)).toEqual(['New.cs']);
    expect(desk.calls.some((c) => c.args[0] === 'undo')).toBe(false);
    expect(toServer(desk.calls)).toEqual(['shelveset create']);
    expect(desk.pending.get(desk.root)).toEqual(before);
    expect(bytes()).toEqual(was);
    expect(desk.mgr.find(ws.id)?.archived).toBe(true);
    // There: a task in the mode with the shelve's files as its own; the shelve deleted once applied; the secret named.
    expect(laptop.calls.filter((c) => c.args[0] === 'shelveset').map((c) => c.args.join(' '))).toEqual(['shelveset apply sh:12 --dontcheckout', 'shelveset delete sh:12']);
    expect(Object.keys(laptop.mgr.find(moved)!.plasticTask!.pendingMode!.laid).sort()).toEqual(['Main.cs', 'New.cs']);
    expect(laptop.mgr.loadHistory<{ text?: string }>(moved).some((l) => /Stayed on desk: \.env/.test(l.text ?? ''))).toBe(true);
  });

  it('a Straight to P task goes as a shelve too, nothing checked in, and goes on there in a folder of its own on P', async () => {
    const desk = await project();
    const laptop = await project();
    const ws = await desk.mgr.createWorktree(desk.id, 'Jump higher', undefined, { landOnBase: true, copy: 'full' });
    desk.agentWrites(ws.path, 'Main.cs', 'class Main { int v1; }\n');
    laptop.shelve.apply = (cwd) => {
      writeFileSync(path.join(cwd, 'Main.cs'), 'class Main { int v1; }\n');
      laptop.pending.set(cwd, [['CH', 'Main.cs']]);
    };
    const moved = await continueOn({ from: mover(desk.mgr), to: mover(laptop.mgr), workspaceId: ws.id, fromPlace: { name: 'desk' }, toPlace: { name: 'laptop' }, projectThere: async () => laptop.id, sleep: async () => undefined });
    expect(toServer(desk.calls)).toEqual(['shelveset create']);
    expect(desk.mgr.find(ws.id)?.archived).toBe(true);
    const there = laptop.mgr.find(moved)!;
    expect(there).toMatchObject({ landOnBase: true, base: '/main' });
    expect(there.branch).toBeUndefined();
    expect(there.path).not.toBe(laptop.root);
    expect(laptop.calls.filter((c) => c.args[0] === 'shelveset').map((c) => [c.cwd, c.args.join(' ')])).toEqual([[there.path, 'shelveset apply sh:12 --dontcheckout'], [laptop.root, 'shelveset delete sh:12']]);
    expect(readFileSync(path.join(there.path, 'Main.cs'), 'utf8')).toBe('class Main { int v1; }\n');
  });

  it('a shelve that fails to apply part way leaves the main folder there as it was: only what it laid is taken back', async () => {
    const laptop = await project();
    const at = (rel: string): string => path.join(laptop.root, rel);
    writeFileSync(at('Notes.txt'), 'mine\n');
    laptop.pending.set(laptop.root, [['PR', 'Notes.txt']]);
    laptop.kept.set(at('Main.cs'), 'class Main {}\n');
    const before = laptop.pending.get(laptop.root);
    const bytes = (): string[] => ['Main.cs', 'Enemy.cs', 'Notes.txt'].map((f) => readFileSync(at(f), 'utf8'));
    const was = bytes();
    laptop.shelve.apply = (cwd) => {
      writeFileSync(path.join(cwd, 'Main.cs'), 'class Main { int v1; }\n');
      writeFileSync(path.join(cwd, 'New.cs'), 'class New {}\n');
      laptop.pending.set(cwd, [...(before ?? []), ['CH', 'Main.cs'], ['CO+CP', 'New.cs']]);
      throw new Error('New.cs is locked');
    };
    const sent = { base: '/main', cs: 7, shelve: 12, files: [{ path: 'Main.cs', gone: false }, { path: 'New.cs', gone: false }] };
    await expect(laptop.mgr.takePendingTask(laptop.id, 'Jump higher', sent)).rejects.toThrow(/locked/);
    expect(laptop.pending.get(laptop.root)).toEqual(before);
    expect(bytes()).toEqual(was);
    expect(existsSync(at('New.cs'))).toBe(false);
  });
});

describe('the agent in pending changes mode', () => {
  it('is never told to check in, and a check-in is refused with what to do instead', () => {
    const prompt = buildPlasticTaskAppend({ branch: '/main', into: '/main', pending: true });
    expect(prompt).toContain('Never check in');
    expect(prompt).not.toContain('cm checkin --all');
    for (const cmd of ['cm checkin --all --private -c="x"', 'cm ci -c=x', '"cm" checkin', 'cm status && cm.exe checkin']) expect(runsTaskCm(cmd, true)).toBe(true);
    expect(runsTaskCm('cm status --short', true)).toBe(false);
    // cm's long names for rm and mv are the same commands (B22-11: an agent's `cm remove` was refused).
    for (const ok of ['cm remove sprites/wall.png', 'cm move a.gd b/a.gd']) expect(runsTaskCm(ok, true), ok).toBe(false);
    expect(runsTaskCm('cm checkin --all', false)).toBe(false);
    const ctx = { cwd: os.tmpdir(), roots: [os.tmpdir()], autoEdit: true, scope: { kind: 'full' }, plasticTask: 'pending' } as unknown as Parameters<typeof denyReason>[2];
    expect(denyReason('Bash', { command: 'cm checkin --all' }, ctx)).toBe(PLASTIC_PENDING_REASON);
  });
});

describe('a file renamed only by letter case (B22-105)', () => {
  it('is one file of the task, as cm prints one MV line, where the disk ignores case', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'case-mv-'));
    writeFileSync(path.join(root, 'Readme.md'), '# Game\n');
    const { cm } = fakeCm((args) => (args[0] === 'status' ? `STATUS 7 rep@server\nMV 100% ${path.join(root, 'README.md')} ${path.join(root, 'Readme.md')} False NO_MERGES\n` : ''));
    const snap = await mainSnapshot(cm, root);
    const caseless = process.platform === 'win32' || process.platform === 'darwin';
    expect(Object.keys(snap).sort()).toEqual(caseless ? ['Readme.md'] : ['README.md', 'Readme.md']);
    rmSync(root, { recursive: true, force: true });
  });
});
