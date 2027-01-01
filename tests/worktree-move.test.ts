import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type LogItem, Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { ShareService } from '../src/core/shares.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { worktreeMover } from '../src/core/worktree-move.js';
import { landAttachments, landFiles, landSession } from '../src/core/move-cargo.js';
import { API } from '../src/ipc/api.js';
import { MoveAsk, type MoveCaller, sendOver } from '../src/machines/move-plan.js';
import { continueOn, copyOver } from '../src/machines/move.js';
import { commitAll } from '../src/workspaces/git.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import { encodeProjectDir } from '../src/agent/runtime/claude/claude-sessions.js';
import type { Workspace, WorkspaceRecord } from '../src/workspaces/types.js';

/** BLG-808, BLG-1413: Continue On moves a worktree with its branch, its conversation, its changes not committed and its scratch folder. */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();

/** A computer: a project (a real repo without an origin), its worktrees, their saved conversations. */
function computer(name: string) {
  const root = mkdtempSync(path.join(tmpdir(), `move-${name}-`));
  dirs.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'start');
  const store = new Store({ ...initialState('room'), selfId: `id-${name}` });
  const workspaces: Workspace[] = [];
  const publish = (): void => store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'bob-api', root, base: 'main', workspaces: [...workspaces] }] });
  publish();
  const histories = new Map<string, readonly unknown[]>();
  let n = 0;
  const add = (ws: Partial<WorkspaceRecord> & { name: string; branch: string; path: string }): Workspace => {
    const w = { id: `${name}-w${++n}`, projectId: 'p', projectRoot: root, kind: 'worktree', createdAt: 0, external: false, ...ws } as unknown as Workspace;
    workspaces.push(w);
    publish();
    return w;
  };
  const patch = (id: string, p: Partial<WorkspaceRecord>): void => {
    const i = workspaces.findIndex((w) => w.id === id);
    workspaces[i] = { ...workspaces[i]!, ...p } as Workspace;
    publish();
  };
  const controller = {
    manager: {
      find: (id: string) => workspaces.find((w) => w.id === id),
      loadHistory: (id: string) => histories.get(id) ?? [],
      saveHistory: (id: string, items: readonly unknown[]) => void histories.set(id, items),
      // The manager's own rule: the first free one of beluga/<name>, beluga/<name>-2…
    freeBranchName: async (_root: string, n: string) => (git(root, 'branch', '--list', `beluga/${n}`) ? `beluga/${n}-2` : `beluga/${n}`),
    createWorktreeOn: async (_p: string, wsName: string, branch: string, extra: Partial<WorkspaceRecord>) => {
        const dir = path.join(root, '..', `${path.basename(root)}-${wsName}-${n + 1}`);
        dirs.push(dir);
        git(root, 'worktree', 'add', '-q', dir, branch);
        return add({ name: wsName, branch, path: dir, ...extra });
      },
      markContinuedOn: (id: string, to: string) => patch(id, { continuedOn: to }),
      // A chat's own worktree (BLG-1616), and a chat made here.
      primaryOf: (chat: { worktrees?: readonly string[] }) => (chat.worktrees ?? []).map((id) => workspaces.find((w) => w.id === id)).find((w) => w && !w.archived),
      createChat: async (_p: string, title: string) => {
        const dir = mkdtempSync(path.join(tmpdir(), 'move-chat-'));
        dirs.push(dir);
        return add({ name: title, branch: '', path: dir, kind: 'chat' });
      },
      markContinuedFrom: (id: string, from: string, carryFrom: string) => patch(id, { continuedFrom: from, carryFrom }),
      liveWorktreesOf: (chat: { worktrees?: readonly string[] }) => (chat.worktrees ?? []).flatMap((id) => workspaces.find((w) => w.id === id && !w.archived) ?? []),
      ownsFolder: (w: Workspace) => w.kind === 'chat',
      sessionMovedHere: (id: string, session: { id: string; runtime: string }, dir: string, was: string) => patch(id, { sessionId: session.id, sessionRuntime: session.runtime, sessionDir: dir, movedSession: { session: session.id, dir: was } }),
      setThread: (id: string, thread: ThreadRecord) => patch(id, { thread }),
      markKept: (id: string, why: string) => patch(id, { kept: { why, at: 1 } }),
      setAgent: () => undefined,
      setModel: () => undefined,
      // As the real one: what came along stays out of the commit.
      commitAll: async (id: string, message: string, opts: { orAsBeluga?: boolean }) => {
        const w = workspaces.find((x) => x.id === id)!;
        return commitAll(w.path, message, { ...opts, leave: w.carried?.files.map((f) => f.path) ?? [] });
      },
    },
    // Archiving takes its folder away (its branch stays), as the real one does.
    archive: async (id: string) => {
      const w = workspaces.find((x) => x.id === id)!;
      if (w.kind === 'worktree') git(root, 'worktree', 'remove', '--force', w.path);
      patch(id, { archived: true });
      return true;
    },
    refresh: async () => undefined,
  } as unknown as WorkspaceController;
  /** A worktree here on beluga/<wsName> with one commit, and what was said in it. */
  const worktree = (wsName: string): Workspace => {
    const dir = path.join(root, '..', `${path.basename(root)}-${wsName}`);
    dirs.push(dir);
    git(root, 'worktree', 'add', '-q', '-b', `beluga/${wsName}`, dir);
    writeFileSync(path.join(dir, 'lexer.ts'), 'export const lex = 1;\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'lexer');
    const w = add({ name: wsName, branch: `beluga/${wsName}`, path: dir });
    histories.set(w.id, [
      { id: 'h1', type: 'chat', channel: `ws:${w.id}`, from: 'p-me', name: 'Kay', text: 'write the lexer', ts: 1, byAgent: false },
      { id: 'h2', type: 'chat', channel: `ws:${w.id}`, from: 'p-me', name: 'Claude', text: 'Lexer done.', ts: 2, byAgent: true },
    ]);
    return w;
  };
  const session = { store, workspaces: controller };
  /** This computer's own folders: attachments, Claude Code's and Codex's. */
  const own = mkdtempSync(path.join(tmpdir(), `move-own-${name}-`));
  dirs.push(own);
  const places = { attachments: path.join(own, 'attachments'), agents: { claude: path.join(own, 'claude'), codex: path.join(own, 'codex') } };
  const caller: MoveCaller & { fail?: string } = {
    async call(method: string, ...args: unknown[]) {
      if (caller.fail === method) throw new Error(`${method} failed`);
      const parsed = API[method as keyof typeof API].args.parse(args) as unknown[];
      const m = worktreeMover(store, controller, places);
      const fn = { 'workspaces.moveCheck': m.check, 'workspaces.movePack': m.packOut, 'workspaces.copyPack': m.copyOut, 'workspaces.moveChunk': m.chunk, 'workspaces.moveReceive': m.receive, 'workspaces.moveLand': (token: string, project: string, from: string, opts?: { threads?: Record<string, string>; copy?: { of: string } }) => m.landIn(token, project, from, opts?.threads, opts?.copy), 'workspaces.moveDone': m.done, 'workspaces.moveUndo': m.undo }[method] as ((...a: unknown[]) => unknown) | undefined;
      if (!fn) throw new Error(`not faked: ${method}`);
      return fn.apply(m, parsed);
    },
  };
  /** A chat (BLG-1616: a Slack mention's on a factory), working in `tree` when given, and what was said in it. */
  const chat = (title: string, tree?: Workspace): Workspace => {
    const dir = mkdtempSync(path.join(tmpdir(), 'move-chat-'));
    dirs.push(dir);
    const c = add({ name: title, branch: '', path: dir, kind: 'chat', ...(tree ? { worktrees: [tree.id] } : {}) });
    if (tree) patch(tree.id, { chat: c.id });
    histories.set(c.id, [{ id: 'c1', type: 'chat', channel: `ws:${c.id}`, from: 'p-me', name: 'Kay', text: 'fix the login', ts: 1, byAgent: false }]);
    return c;
  };
  return { root, store, workspaces, histories, caller, worktree, chat, session, places, patch };
}

const go = (a: ReturnType<typeof computer>, b: ReturnType<typeof computer>, id: string, extra: Partial<Parameters<typeof continueOn>[0]> = {}) =>
  continueOn({ from: a.caller, to: b.caller, workspaceId: id, fromPlace: { name: 'This Mac' }, toPlace: { id: '0123456789abcdef', name: 'build-box' }, projectThere: async () => 'p', sleep: async () => undefined, ...extra });

describe('Continue On another computer (BLG-808)', () => {
  it('moves a worktree with its branch and its conversation; the old one is archived only after', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('lexer');
    const made = await go(a, b, ws.id);
    const there = b.workspaces.find((w) => w.id === made)!;
    expect(there).toMatchObject({ branch: 'beluga/lexer', continuedFrom: 'This Mac', carryFrom: 'your agent on This Mac' });
    expect(git(there.path, 'log', '-1', '--format=%s')).toBe('lexer');
    const said = b.histories.get(made) as LogItem[];
    expect(said.filter((l) => l.type === 'chat').map((l) => (l as { text: string }).text)).toEqual(['write the lexer', 'Lexer done.']);
    expect(said.every((l) => l.channel === `ws:${made}`)).toBe(true);
    expect(a.workspaces.find((w) => w.id === ws.id)).toMatchObject({ archived: true, continuedOn: 'build-box' });
  });

  it('moves a chat with its own worktree: the chat’s conversation, the worktree’s branch; both archived there (BLG-1616)', async () => {
    const a = computer('box');
    const b = computer('mac');
    const tree = a.worktree('login');
    const c = a.chat('fix the login', tree);
    const made = await go(a, b, c.id);
    const here = b.workspaces.find((w) => w.id === made)!;
    expect(here).toMatchObject({ kind: 'worktree', branch: 'beluga/login', continuedFrom: 'This Mac' });
    const said = (b.histories.get(made) as LogItem[]).filter((l) => l.type === 'chat').map((l) => (l as { text: string }).text);
    expect(said).toEqual(['fix the login']);
    expect(a.workspaces.find((w) => w.id === c.id)).toMatchObject({ archived: true, continuedOn: 'build-box' });
    expect(a.workspaces.find((w) => w.id === tree.id)).toMatchObject({ archived: true });
  });

  it('moves a chat with no worktree as a chat, with no project asked for there (BLG-1616)', async () => {
    const a = computer('box');
    const b = computer('mac');
    const c = a.chat('what does login do');
    const made = await go(a, b, c.id, { projectThere: async () => Promise.reject(new Error('no project for a chat')) });
    expect(b.workspaces.find((w) => w.id === made)).toMatchObject({ kind: 'chat', continuedFrom: 'This Mac', carryFrom: 'your agent on This Mac' });
    expect((b.histories.get(made) as LogItem[]).some((l) => l.type === 'chat')).toBe(true);
    expect(a.workspaces.find((w) => w.id === c.id)).toMatchObject({ archived: true });
  });

  it('copies someone else’s worktree: a branch of its own here, changes and conversation along, and theirs stays as it was (BLG-1768)', async () => {
    const a = computer('box');
    const b = computer('mac');
    const ws = a.worktree('lexer');
    a.patch(ws.id, { model: 'opus' } as never);
    writeFileSync(path.join(ws.path, 'lexer.ts'), 'export const lex = 2;\n');
    // What holds a secret stays, by its name or in what was said.
    writeFileSync(path.join(ws.path, 'id_rsa'), 'key\n');
    const token = `ghp_${'a'.repeat(36)}`;
    a.histories.set(ws.id, [...a.histories.get(ws.id)!, { id: 'h3', type: 'chat', channel: `ws:${ws.id}`, from: 'p-me', name: 'Kay', text: `use ${token}`, ts: 3, byAgent: false }] as LogItem[]);
    const head = git(ws.path, 'rev-parse', 'HEAD');
    // A branch of that name here is the taker's own: never touched.
    git(b.root, 'branch', 'beluga/lexer');
    const own = git(b.root, 'rev-parse', 'beluga/lexer');
    const made = await copyOver({ from: a.caller, to: b.caller, workspaceId: ws.id, fromPlace: { name: 'build-box' }, toPlace: { name: 'This Mac' }, projectThere: async () => 'p', of: 'Ada' });
    const here = b.workspaces.find((w) => w.id === made)!;
    expect(here.branch).toBe('beluga/lexer-2');
    expect(here).toMatchObject({ continuedFrom: 'build-box', carryFrom: 'Ada’s agent on build-box' });
    expect(here.model).toBeUndefined();
    expect(git(here.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(path.join(here.path, 'lexer.ts'), 'utf8')).toBe('export const lex = 2;\n');
    expect((b.histories.get(made) as LogItem[]).filter((l) => l.type === 'chat')).toHaveLength(3);
    expect(JSON.stringify(b.histories.get(made))).not.toContain(token);
    expect(existsSync(path.join(here.path, 'id_rsa'))).toBe(false);
    expect(git(b.root, 'rev-parse', 'beluga/lexer')).toBe(own);
    // Theirs: there, not archived, its changes still not committed.
    expect(a.workspaces.find((w) => w.id === ws.id)?.archived).toBeUndefined();
    expect(git(ws.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(ws.path, 'status', '--porcelain')).toContain('lexer.ts');
  });

  it('copies a chat with no worktree to run a command on: its files, no secret, nothing of the conversation, and it stays', async () => {
    const a = computer('mac');
    const b = computer('box');
    const c = a.chat('print a tree');
    writeFileSync(path.join(c.path, 'tree.py'), 'print("*")\n');
    writeFileSync(path.join(c.path, '.env'), 'KEY=1\n');
    const check = (await a.caller.call('workspaces.moveCheck', c.id)) as { chat?: true };
    expect(check.chat).toBe(true);
    const packed = (await a.caller.call('workspaces.movePack', c.id, { to: 'box', snapshot: true })) as { token: string; chunks: number };
    await sendOver(a.caller, b.caller, 'workspaces', packed, () => undefined, 'box');
    const id = (await b.caller.call('workspaces.moveLand', packed.token, 'p1', 'mac')) as string;
    const there = b.workspaces.find((w) => w.id === id)!;
    expect(readFileSync(path.join(there.path, 'tree.py'), 'utf8')).toBe('print("*")\n');
    expect(existsSync(path.join(there.path, '.env'))).toBe(false);
    expect((b.histories.get(id) as LogItem[]).some((l) => l.type === 'chat')).toBe(false);
    expect(a.workspaces.find((w) => w.id === c.id)?.archived).toBeFalsy();
  });

  it('carries changes not committed and its scratch folder there, without committing them, and back again (BLG-1413)', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('parser');
    const head = git(ws.path, 'rev-parse', 'HEAD');
    writeFileSync(path.join(ws.path, 'lexer.ts'), 'export const lex = 2;\n');
    writeFileSync(path.join(ws.path, 'parser.ts'), 'export const parse = 2;\n');
    writeFileSync(path.join(ws.path, 'logo.bin'), Buffer.from([0, 255, 1, 254, 0, 10]));
    git(ws.path, 'add', 'logo.bin');
    mkdirSync(path.join(ws.path, '.beluga/scratch/shots'), { recursive: true });
    writeFileSync(path.join(ws.path, '.beluga/scratch/shots/01-home.png'), Buffer.from([137, 80, 78, 71]));
    writeFileSync(path.join(ws.path, '.beluga/scratch/notes.md'), '# notes\n');

    const made = await go(a, b, ws.id);
    const there = b.workspaces.find((w) => w.id === made)!;
    // Nothing was committed: the same commit there, the changes waiting as they were.
    expect(git(there.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(a.root, 'rev-parse', 'beluga/parser')).toBe(head);
    expect(readFileSync(path.join(there.path, 'lexer.ts'), 'utf8')).toBe('export const lex = 2;\n');
    expect(readFileSync(path.join(there.path, 'parser.ts'), 'utf8')).toBe('export const parse = 2;\n');
    expect([...readFileSync(path.join(there.path, 'logo.bin'))]).toEqual([0, 255, 1, 254, 0, 10]);
    expect(git(there.path, 'status', '--porcelain', '--', 'lexer.ts', 'parser.ts', 'logo.bin').split('\n').map((l) => l.trim()).sort()).toEqual(['?? logo.bin', '?? parser.ts', 'M lexer.ts']);
    expect([...readFileSync(path.join(there.path, '.beluga/scratch/shots/01-home.png'))]).toEqual([137, 80, 78, 71]);
    expect(readFileSync(path.join(there.path, '.beluga/scratch/notes.md'), 'utf8')).toBe('# notes\n');
    const said = b.histories.get(made) as { text?: string }[];
    expect(said.at(-1)?.text).toMatch(/with its changes not committed and its scratch folder/);

    // And back to the first computer the same way, with what changed there.
    writeFileSync(path.join(there.path, 'parser.ts'), 'export const parse = 3;\n');
    const back = await continueOn({ from: b.caller, to: a.caller, workspaceId: made, fromPlace: { id: '0123456789abcdef', name: 'build-box' }, toPlace: { name: 'This Mac' }, projectThere: async () => 'p', sleep: async () => undefined });
    const home = a.workspaces.find((w) => w.id === back)!;
    expect(home).toMatchObject({ branch: 'beluga/parser', continuedFrom: 'build-box' });
    expect(git(home.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(path.join(home.path, 'parser.ts'), 'utf8')).toBe('export const parse = 3;\n');
    expect(readFileSync(path.join(home.path, 'lexer.ts'), 'utf8')).toBe('export const lex = 2;\n');
    expect(readFileSync(path.join(home.path, '.beluga/scratch/notes.md'), 'utf8')).toBe('# notes\n');
    expect(b.workspaces.find((w) => w.id === made)).toMatchObject({ archived: true, continuedOn: 'This Mac' });
  });

  it('a chat goes whole, there and back: every message, its session, its files byte for byte, its attachments and its threads (BLG-1694)', async () => {
    const mac = computer('mac');
    const box = computer('box');
    const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7) % 256));
    const put = (file: string, data: string | Buffer): void => (mkdirSync(path.dirname(file), { recursive: true }), writeFileSync(file, data));
    const c = mac.chat('plan the launch');
    put(path.join(c.path, 'report/launch.bin'), bytes);
    put(path.join(c.path, '.env'), 'TOKEN=not-for-others\n');
    put(path.join(c.path, '.beluga/scratch/sent/shot.png'), bytes);
    put(path.join(mac.places.attachments, 'shot-1.png'), bytes);
    put(path.join(mac.places.attachments, 'pastes', 'pasted-1.txt'), 'a long paste');
    const sessionAt = (at: typeof mac, dir: string): string => path.join(at.places.agents.claude, 'projects', encodeProjectDir(dir));
    put(path.join(sessionAt(mac, c.path), 'sess-1.jsonl'), '{"said":"token not-for-others"}\n');
    put(path.join(sessionAt(mac, c.path), 'sess-1/tool-results/a.txt'), 'long output');
    // A thread with its own scratch folder and a Codex session, and one that ended (in the Archive).
    const record = (parent: string): ThreadRecord => ({ parent, parentTitle: 'plan the launch', root: parent, depth: 1, task: 'look', startedAt: 1, owed: [] });
    const kid = mac.chat('look into it');
    put(path.join(kid.path, '.beluga/scratch/notes.md'), '# thread notes\n');
    const rollout = 'sessions/2026/12/21/rollout-2026-12-21T10-00-00-0199aaaa-1111-2222-3333-444455556666.jsonl';
    put(path.join(mac.places.agents.codex, rollout), '{"type":"session_meta"}\n');
    mac.patch(kid.id, { thread: record(`ws:${c.id}`), sessionId: '0199aaaa-1111-2222-3333-444455556666', sessionRuntime: 'codex' });
    const ended = mac.chat('an ended one');
    mac.patch(ended.id, { thread: record(`ws:${c.id}`), archived: true });
    mac.patch(c.id, { sessionId: 'sess-1', sessionDir: c.path });
    const paste = path.join(mac.places.attachments, 'pastes', 'pasted-1.txt');
    mac.histories.set(c.id, [
      { id: 'c1', type: 'chat', channel: `ws:${c.id}`, from: 'id-mac', name: 'Kay', text: `look: [📎 image 1 (png, 4K)](klaud-attachment:id-mac/shot-1.png)\n\`${paste}\``, ts: 1, byAgent: false },
      { id: 'c2', type: 'agent', channel: `ws:${c.id}`, owner: 'id-mac', requestId: 'r1', status: 'done', steps: ['Read'], subagents: [], text: `See ${c.path}/report/launch.bin, and the thread ws:${kid.id}.`, ts: 2 },
    ]);

    const check = async (at: typeof mac, id: string): Promise<Workspace> => {
      const here = at.workspaces.find((w) => w.id === id)!;
      expect(readFileSync(path.join(here.path, 'report/launch.bin')).equals(bytes)).toBe(true);
      expect(readFileSync(path.join(here.path, '.beluga/scratch/sent/shot.png')).equals(bytes)).toBe(true);
      expect(readFileSync(path.join(at.places.attachments, 'shot-1.png')).equals(bytes)).toBe(true);
      // Its session is where its agent looks for it, without the value of the .env, which stays.
      expect(here).toMatchObject({ sessionId: 'sess-1', sessionDir: here.path });
      expect(readFileSync(path.join(sessionAt(at, here.path), 'sess-1.jsonl'), 'utf8')).toBe('{"said":"token [secret]"}\n');
      expect(readFileSync(path.join(sessionAt(at, here.path), 'sess-1/tool-results/a.txt'), 'utf8')).toBe('long output');
      const kids = at.workspaces.filter((w) => w.thread?.parent === `ws:${id}`);
      expect(kids.map((w) => [w.name, Boolean(w.archived), w.thread!.root, w.thread!.parentGone])).toEqual([['look into it', false, `ws:${id}`, undefined], ['an ended one', true, `ws:${id}`, undefined]]);
      expect(readFileSync(path.join(kids[0]!.path, '.beluga/scratch/notes.md'), 'utf8')).toBe('# thread notes\n');
      expect(kids[0]).toMatchObject({ sessionRuntime: 'codex' });
      expect(readFileSync(path.join(at.places.agents.codex, rollout), 'utf8')).toBe('{"type":"session_meta"}\n');
      const said = at.histories.get(id) as (LogItem & { text: string; owner?: string })[];
      expect(said.slice(0, 2).map((l) => l.id)).toEqual(['c1', 'c2']);
      const self = at.store.getState().selfId;
      expect(said[0]!.text).toBe(`look: [📎 image 1 (png, 4K)](beluga-attachment:${self}/shot-1.png)\n\`${path.join(at.places.attachments, 'pastes', 'pasted-1.txt')}\``);
      expect(said[1]).toMatchObject({ owner: self, text: `See ${here.path}/report/launch.bin, and the thread ws:${kids[0]!.id}.` });
      return here;
    };

    const there = await check(box, await go(mac, box, c.id));
    // The .env could not go: the old copy says so, so nothing sweeps it.
    expect(existsSync(path.join(there.path, '.env'))).toBe(false);
    expect(mac.workspaces.find((w) => w.id === c.id)).toMatchObject({ archived: true, continuedOn: 'build-box', kept: { why: expect.any(String) as string } });
    expect(mac.workspaces.find((w) => w.id === kid.id)).toMatchObject({ archived: true, continuedOn: 'build-box' });
    await check(mac, await go(box, mac, there.id));
    // All of it went back: nothing holds the copy there.
    expect(box.workspaces.every((w) => w.archived)).toBe(true);
    expect(box.workspaces.some((w) => w.kept)).toBe(false);
  });

  it('refuses a package whose files would land outside their folder', () => {
    const out = mkdtempSync(path.join(tmpdir(), 'move-out-'));
    dirs.push(out);
    const data = Buffer.from('x').toString('base64');
    expect(() => landFiles(path.join(out, 'in'), [{ path: '../evil', data }])).toThrow();
    expect(() => landAttachments([{ kind: 'image', name: '../evil.png', data }], path.join(out, 'in'))).toThrow();
    expect(landSession({ id: 's1', runtime: 'claude', files: [{ path: 's1.jsonl', data }, { path: 'other.jsonl', data }] }, out, { claude: out })).toBe(false);
    expect(landSession({ id: 's1', runtime: 'codex', files: [{ path: '../../config-s1.jsonl', data }] }, out, { codex: out })).toBe(false);
  });

  it.each([
    ['ignores .beluga', '.beluga\nnode_modules\ndist/\n'],
    ['does not ignore .beluga', 'node_modules\ndist/\n'],
  ])('a project that %s: its changes and Beluga’s own folder go, build output never', async (_name, ignore) => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('ignored');
    writeFileSync(path.join(ws.path, '.gitignore'), ignore);
    writeFileSync(path.join(ws.path, 'lexer.ts'), 'export const lex = 9;\n');
    for (const [rel, text] of [['.beluga/scratch/log.txt', 'a log'], ['.beluga/reports/found.md', '# found'], ['node_modules/x/index.js', 'x'], ['dist/out.js', 'x']] as const) {
      mkdirSync(path.dirname(path.join(ws.path, rel)), { recursive: true });
      writeFileSync(path.join(ws.path, rel), text);
    }
    const made = await go(a, b, ws.id);
    const at = b.workspaces.find((w) => w.id === made)!.path;
    expect(readFileSync(path.join(at, 'lexer.ts'), 'utf8')).toBe('export const lex = 9;\n');
    expect(readFileSync(path.join(at, '.gitignore'), 'utf8')).toBe(ignore);
    expect(readFileSync(path.join(at, '.beluga/scratch/log.txt'), 'utf8')).toBe('a log');
    expect(readFileSync(path.join(at, '.beluga/reports/found.md'), 'utf8')).toBe('# found');
    expect(existsSync(path.join(at, 'node_modules'))).toBe(false);
    expect(existsSync(path.join(at, 'dist'))).toBe(false);
  });

  it('still commits them first when you ask', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('parser');
    writeFileSync(path.join(ws.path, 'parser.ts'), 'export const parse = 2;\n');
    const made = await go(a, b, ws.id, { commit: true });
    const there = b.workspaces.find((w) => w.id === made)!;
    expect(git(there.path, 'show', 'HEAD:parser.ts')).toBe('export const parse = 2;');
    expect(git(there.path, 'log', '-1', '--format=%s')).toMatch(/before continuing on build-box/);
  });

  it('with commit, files that came along as the task started still go along, not committed (B2-57)', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('parser');
    writeFileSync(path.join(ws.path, 'parser.ts'), 'export const parse = 2;\n');
    writeFileSync(path.join(ws.path, 'came.ts'), 'export const came = 1;\n');
    Object.assign(ws, { carried: { from: 'the main folder', files: [{ path: 'came.ts', hash: '' }] } });
    const made = await go(a, b, ws.id, { commit: true });
    const there = b.workspaces.find((w) => w.id === made)!;
    expect(git(there.path, 'show', 'HEAD:parser.ts')).toBe('export const parse = 2;');
    expect(git(there.path, 'ls-files', 'came.ts')).toBe('');
    expect(readFileSync(path.join(there.path, 'came.ts'), 'utf8')).toBe('export const came = 1;\n');
  });

  it('waits for its agent’s turn when you say so (asked first)', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('busy');
    let checks = 0;
    const busyFirst: MoveCaller = { call: async (m: string, ...args: unknown[]) => { const r = await a.caller.call(m, ...args); return m === 'workspaces.moveCheck' && checks++ < 1 ? { ...(r as object), busy: true } : r; } };
    const asked = await continueOn({ from: busyFirst, to: b.caller, workspaceId: ws.id, fromPlace: { name: 'This Mac' }, toPlace: { name: 'build-box' }, projectThere: async () => 'p' }).catch((e: unknown) => e);
    expect((asked as MoveAsk).kind).toBe('running');
    checks = 0;
    await continueOn({ from: busyFirst, to: b.caller, workspaceId: ws.id, fromPlace: { name: 'This Mac' }, toPlace: { name: 'build-box' }, projectThere: async () => 'p', wait: true, sleep: async () => undefined });
    expect(b.workspaces).toHaveLength(1);
  });

  it('a move that fails leaves the worktree where it was; one whose old one can’t be archived is archived there again', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('safe');
    await expect(go(a, b, ws.id, { projectThere: async () => 'missing' })).rejects.toThrow(/project isn’t here/);
    expect(a.workspaces.find((w) => w.id === ws.id)?.archived).toBeUndefined();
    expect(b.workspaces).toEqual([]);
    expect(git(b.root, 'branch', '--list', 'beluga/safe')).toBe('');

    a.caller.fail = 'workspaces.moveDone';
    const old: unknown[] = [];
    await expect(go(a, b, ws.id, { onLanded: (made) => void old.push(b.workspaces.some((w) => w.id === made), a.workspaces.find((w) => w.id === ws.id)?.archived) })).rejects.toThrow(/moveDone failed/);
    // Told it landed while the old one was still there, so the screen can go straight to it.
    expect(old).toEqual([true, undefined]);
    expect(a.workspaces.find((w) => w.id === ws.id)?.archived).toBeUndefined();
    expect(b.workspaces.every((w) => w.archived)).toBe(true);
  });
});

/** The same with the real workspaces on both ends: what the next message starts its agent with. */
describe('the next message after a move (BLG-1694)', () => {
  it('on a factory, keeps a local model’s session as its own: the same model resumes it, Claude gets the conversation', async () => {
    const box = await real('box');
    try {
      const chat = (await box.c.newChat('chats', 'deploys', undefined, { quiet: true }))!;
      const channel = `ws:${chat.id}`;
      let runtime: string | undefined = 'local';
      box.c.attachLocalRuntimes(() => runtime);
      box.c.place(channel)!.onSession('sess-9');
      expect(box.c.manager.find(chat.id)?.sessionRuntime).toBe('local');
      expect(box.c.place(channel)?.resume).toBe('sess-9');
      expect(box.c.withCarry(channel, 'go on')).toBe('go on');
      box.c.ensureLoaded(chat.id);
      box.store.dispatch({ type: 'history', channel, items: [{ id: 'h1', type: 'chat', channel, from: 'box', name: 'Kay', text: 'how do deploys work', ts: 1, byAgent: false }] });
      runtime = undefined;
      expect(box.c.place(channel)?.resume).toBeUndefined();
      expect(box.c.withCarry(channel, 'go on')).toContain('how do deploys work');
    } finally {
      box.c.stop?.();
    }
  });

  const real = async (name: string) => {
    const home = mkdtempSync(path.join(tmpdir(), `move-real-${name}-`));
    dirs.push(home);
    const files = new WorkspaceStore(home);
    files.saveConfig({ roots: [], projects: [], hidden: [] });
    const store = new Store({ ...initialState('room'), selfId: name });
    const c = new WorkspaceController({ manager: new WorkspaceManager(files), store, shares: new ShareService([]), selfId: () => name, toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(home, 'claude') });
    await c.refresh();
    const mover = worktreeMover(store, c, { attachments: path.join(home, 'attachments'), agents: { claude: path.join(home, 'claude'), codex: path.join(home, 'codex') } });
    return { home, store, c, mover };
  };

  it('resumes the session that came along; another agent gets the conversation replayed', async () => {
    const box = await real('box');
    const mac = await real('mac');
    try {
      const land = async (agent?: { runtime: string; model: string; label: string }): Promise<string> => {
        const chat = (await box.c.newChat('chats', 'deploys', undefined, { quiet: true }))!;
        const session = path.join(box.home, 'claude', 'projects', encodeProjectDir(chat.path), 'sess-9.jsonl');
        mkdirSync(path.dirname(session), { recursive: true });
        writeFileSync(session, '{}\n');
        box.c.manager.rememberSession(chat.id, 'sess-9', 'claude', chat.path);
        box.c.manager.saveHistory(chat.id, [{ id: 'h1', type: 'chat', channel: `ws:${chat.id}`, from: 'box', name: 'Kay', text: 'how do deploys work', ts: 1, byAgent: false }, ...(agent ? [{ id: 'h2', type: 'agent' as const, channel: `ws:${chat.id}`, owner: 'box', requestId: 'r1', status: 'done' as const, steps: [], subagents: [], text: 'With a script.', ts: 2, agent }] : [])]);
        const packed = await box.mover.packOut(chat.id, { to: 'mac' });
        for (let n = 0; n < packed.chunks; n++) mac.mover.receive(packed.token, n, packed.chunks, box.mover.chunk(packed.token, n));
        const id = await mac.mover.landIn(packed.token, 'chats', 'box');
        mac.c.ensureLoaded(id);
        return id;
      };
      const same = await land();
      expect(mac.c.place(`ws:${same}`)).toMatchObject({ resume: 'sess-9', forkSession: false });
      const said = mac.c.withCarry(`ws:${same}`, 'go on');
      expect(said).toMatch(/go on$/);
      expect(said).not.toContain('how do deploys work');
      expect(mac.c.withCarry(`ws:${same}`, 'and then')).toBe('and then');

      const other = await land();
      mac.c.manager.setAgent(other, { runtime: 'codex' } as never);
      expect(mac.c.place(`ws:${other}`)?.resume).toBeUndefined();
      expect(mac.c.withCarry(`ws:${other}`, 'go on')).toContain('how do deploys work');

      // A factory's local model answered last: Claude here never resumes that session (it would ask Anthropic for the model).
      const local = await land({ runtime: 'local', model: 'deepseek-v4.1-flash', label: 'Lucebox' });
      expect(mac.c.place(`ws:${local}`)?.resume).toBeUndefined();
      expect(mac.c.withCarry(`ws:${local}`, 'go on')).toContain('how do deploys work');
    } finally {
      box.c.stop();
      mac.c.stop();
    }
  });
});
