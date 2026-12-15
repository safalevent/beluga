import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { runAsAsker } from '../src/core/client-context.js';
import { Plans } from '../src/core/plans/plans.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { API } from '../src/ipc/api.js';
import { SentinelDraftSchema } from '../src/core/sentinel/schema.js';
import { withDefaults } from '../src/ipc/state-compat.js';
import { type AskedBy, askedByOf, isAsked } from '../src/shared/asked-by.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { brief, setup } from './sentinel-fakes.js';

/**
 * Work another device asked for (BLG-1340): what is made while a device link's request is handled
 * remembers that device (the door sets it from the link's certificate, machines-door.test.ts), a
 * caller can't say it, a fork or a thread keeps it, Take Over Here clears it, and an older host's
 * state (no such field) reads as none.
 */

const MAC: AskedBy = { kind: 'device', id: '0123456789abcdef', name: 'MacBook' };
const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

let store: Store;
let ctl: WorkspaceController;

beforeEach(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-asked-')));
  const repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  sh(repo, 'init', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-m', 'init');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  store = new Store(initialState('room'));
  ctl = new WorkspaceController({
    manager: new WorkspaceManager(wsStore),
    store,
    shares: new ShareService([]),
    selfId: () => 'me',
    toast: () => undefined,
    intend: () => undefined,
    askClaude: () => undefined,
    claudeHome: path.join(base, 'claude'),
    moveToTrash: async () => undefined,
  });
  await ctl.refresh();
});

const projectId = (): string => store.getState().projects.find((p) => p.root)!.id;
const shown = (id: string) => store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);

describe('askedBy on work', () => {
  it('work made for a device link remembers it; work made here has none', async () => {
    const asked = await runAsAsker(MAC, () => ctl.newChat(projectId(), 'from the MacBook', undefined, { quiet: true }));
    const own = await ctl.newChat(projectId(), 'mine', undefined, { quiet: true });
    expect(shown(asked!.id)?.askedBy).toEqual(MAC);
    expect(shown(own!.id)?.askedBy).toBeUndefined();
    const tree = await runAsAsker(MAC, () => ctl.newWorktree(projectId(), 'asked-tree', { quiet: true }));
    expect(shown(tree!.id)?.askedBy).toEqual(MAC);
  });

  it('a fork and a thread of asked work keep it', async () => {
    const tree = await runAsAsker(MAC, () => ctl.newWorktree(projectId(), 'asked-tree', { quiet: true }));
    const fork = await ctl.fork(tree!.id, 'its-fork');
    expect(shown(fork!.id)?.askedBy).toEqual(MAC);
    const thread = { parent: `ws:${tree!.id}`, parentTitle: 'asked-tree', root: `ws:${tree!.id}`, depth: 1, task: 't', startedAt: 1, owed: [] };
    const child = await ctl.newChat(projectId(), 'a thread', undefined, { quiet: true, thread });
    expect(shown(child!.id)?.askedBy).toEqual(MAC);
  });

  it('Take Over Here clears it, and it stays cleared after a restart', async () => {
    const asked = await runAsAsker(MAC, () => ctl.newChat(projectId(), 'from the MacBook', undefined, { quiet: true }));
    ctl.takeOver(asked!.id);
    expect(isAsked(shown(asked!.id))).toBe(false);
    await ctl.refresh();
    expect(isAsked(shown(asked!.id))).toBe(false);
  });

  it('a caller cannot set it: the start calls drop it', () => {
    const fake = { askedBy: MAC };
    const startWorktree = API['workspaces.startWorktree'].args.parse(['p', 'hi', fake]) as unknown[];
    const startChat = API['workspaces.startChat'].args.parse(['p', 'hi', null, fake]) as unknown[];
    expect(startWorktree[2]).not.toHaveProperty('askedBy');
    expect(startChat[3]).not.toHaveProperty('askedBy');
    expect(SentinelDraftSchema.parse({ ...brief, ...fake })).not.toHaveProperty('askedBy');
  });

  it('plans and sentinels made for a device link remember it', () => {
    const { sentinels } = setup();
    expect(runAsAsker(MAC, () => sentinels.create(brief)).askedBy).toEqual(MAC);
    expect(sentinels.create(brief).askedBy).toBeUndefined();
    const plans = new Plans({ store: new Store(initialState('room')), dir: null } as never);
    expect(plans.create({ home: 'ws:x', goal: 'g', askedBy: MAC }, { kind: 'person', id: 'me', name: 'me' } as never).askedBy).toEqual(MAC);
  });
});

describe('reading askedBy', () => {
  it('an older host’s state (no field) reads as none', () => {
    const older = { ...initialState('room'), projects: [{ id: 'p', name: 'app', root: '/code/app', base: 'main', workspaces: [{ id: 'w', name: 'w', kind: 'worktree' }] }] };
    const state = withDefaults(older as never);
    expect(isAsked(state.projects[0]!.workspaces[0])).toBe(false);
  });

  it('only a whole asker of a known kind reads as one', () => {
    expect(askedByOf(MAC)).toEqual(MAC);
    expect(askedByOf({ kind: 'friend', id: 'p-bob', name: 'Bob' })).toEqual({ kind: 'friend', id: 'p-bob', name: 'Bob' });
    expect(askedByOf({ kind: 'robot', id: 'x', name: 'y' })).toBeUndefined();
    expect(askedByOf({ kind: 'device', name: 'no id' })).toBeUndefined();
    expect(askedByOf(undefined)).toBeUndefined();
  });
});
