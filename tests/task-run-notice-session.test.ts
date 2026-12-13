import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createMockBackend } from '../src/agent/mock.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { PeerClient } from '../src/net/peer-client.js';
import { BELUGA_ASKER } from '../src/shared/task-run-notice.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { attach, waitFor } from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it('a task-run notice is Beluga’s line in the chat, and its agent hears it from Beluga (BLG-1258)', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-task-run-'));
  const files = new WorkspaceStore(home);
  files.saveConfig({ roots: [], projects: [], hidden: [] });
  const manager = new WorkspaceManager(files);
  const store = new Store(initialState('demo'));
  const runs: AgentRunInput[] = [];
  const session = new Session({
    client: new PeerClient({ url: 'ws://127.0.0.1:1', keys: deriveKeys(generateSecret()), profile: { name: 'Kayra', shares: [], agent: true } }),
    store,
    shares: new ShareService([]),
    workspaces: manager,
    agentCwd: home,
    createAgent: (bridge) => ({ ...createMockBackend(bridge, 0), run: vi.fn(async (input: AgentRunInput) => (runs.push(input), 'ok')) }),
  });
  const client = attach(session);
  cleanups.push(async () => {
    client.close();
    await session.stop();
    rmSync(home, { recursive: true, force: true });
  });
  const controller = session.workspaces!;
  await controller.refresh();
  const chat = (await controller.newChat('chats', 'Coordinate', undefined, { quiet: true }))!;
  const channel = `ws:${chat.id}`;

  session.noticeToOwnClaude('[Beluga: an automatic notice] RAT-2204, a task you started, finished its run.', channel, { key: 'RAT-2204', worktree: 'wt-x', outcome: 'done' });

  const here = store.getState().log.filter((l) => l.channel === channel);
  expect(here.filter((l) => l.type === 'chat')).toEqual([]);
  expect(here.find((l) => l.type === 'system')).toMatchObject({ text: 'RAT-2204 finished its run', taskRun: { key: 'RAT-2204', worktree: 'wt-x', outcome: 'done' } });
  await waitFor(() => runs.length > 0);
  expect(runs[0]!.requesterName).toBe(BELUGA_ASKER);
  expect(runs[0]!.prompt).toContain('RAT-2204, a task you started');
});
