import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { CHATS_PROJECT, WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { attach, waitFor } from './helpers.js';

/**
 * "Never change main": a chat in a project's main folder is questions only, and asking for a
 * change there turns that same chat into a new worktree, where Claude goes on.
 */

const keys = deriveKeys(generateSecret());
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];
const home = process.env.BELUGA_HOME;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-move-')));
  process.env.BELUGA_HOME = path.join(base, 'klaud-home');
  terminals = new TerminalManager();
  hub = await startHub({ keys });
});

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  process.env.BELUGA_HOME = home;
  delete process.env.CLAUDE_CONFIG_DIR;
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

function repo(): string {
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(base, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  // Beluga's own commits here (a merge's squash) need a name: a CI runner's user has none.
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 'T');
  writeFileSync(path.join(dir, 'README.md'), '# app\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}

async function solo(dir: string, script: (input: AgentRunInput) => Promise<string>, opts: { movedGraceMs?: number } = {}) {
  const store = new Store(initialState('test', 'ask'));
  const client = new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'kay', shares: [], agent: true }, reconnect: false });
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [dir], hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const session = new Session({
    ...opts,
    client,
    store,
    shares: new ShareService([]),
    agentCwd: base,
    workspaces,
    terminals,
    hasGh: async () => false,
    findPr: async () => undefined,
    open: () => undefined,
    desktopNotify: () => undefined,
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    saveSettings: () => undefined,
    createAgent: (): AgentBackend => ({
      nameTask: async () => 'blue-button',
      run: async (input) => {
        runs.push(input);
        return script(input);
      },
    }),
  });
  const screen = attach(session);
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  return { session, state: store.getState, screen: screen.store, runs, workspaces };
}

describe('a chat with no project moves itself', () => {
  /** Like real Claude in a chat with no project: it moves before it changes the project. */
  const mover = (project?: string) => async (input: AgentRunInput): Promise<string> => {
    input.place?.onSession('session-3');
    if (input.continueInWorktree && /README/.test(input.prompt)) return `told: ${await input.continueInWorktree('Add a line to the README', project ? { project } : {})}`;
    return 'Answered.';
  };
  const plainChat = async (kay: Awaited<ReturnType<typeof solo>>, first: string) => {
    await kay.session.workspaces!.startChat(CHATS_PROJECT, first);
    await waitFor(() => kay.runs.length >= 1, 4000);
    return kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
  };
  const worktreeOf = (kay: Awaited<ReturnType<typeof solo>>, id: string) => kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.chat === id);

  it('with Move: Ask first, asks before it moves even when the project is clear', { timeout: 20_000 }, async () => {
    const kay = await solo(repo(), mover('app'));
    kay.session.setPrefs({ moveToWorktree: 'ask' });
    const chat = await plainChat(kay, 'Add a line to the README of app');
    await waitFor(() => kay.state().questions.length === 1, 8000);
    const q = kay.state().questions[0]!;
    expect(q.question).toMatchObject({ kind: 'question', questions: [{ question: 'Work in a new worktree of app?' }] });
    kay.session.questions.answer(q.qid, { kind: 'answers', answers: { x: 'Work there' } });
    await waitFor(() => Boolean(worktreeOf(kay, chat.id)), 15_000);
  });
});
