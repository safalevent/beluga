import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/ipc/api.js';
import { WS_NAME_MAX, WsHandoffBody, WsInviteBody, wsWireName } from '../src/protocol.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

let home: string;
let manager: WorkspaceManager;

beforeEach(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), 'beluga-rename-'));
  const store = new WorkspaceStore(home);
  store.saveConfig({ roots: [], projects: [], hidden: [] });
  manager = new WorkspaceManager(store);
  await manager.refresh();
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('workspace rename', () => {
  it('validates and trims names at the IPC boundary', () => {
    expect(parseArgs('workspaces.rename', ['chat-1', '  New name  '])).toEqual(['chat-1', 'New name']);
    for (const name of ['', '   ', 'x'.repeat(201)]) {
      expect(() => parseArgs('workspaces.rename', ['chat-1', name])).toThrow();
    }
    expect(parseArgs('workspaces.rename', ['chat-1', 'x'.repeat(200)])).toEqual(['chat-1', 'x'.repeat(200)]);
  });

  it('keeps an explicit name against automatic titles after restart', async () => {
    const chat = await manager.createChat('chats', 'First message');
    manager.rename(chat.id, 'Plan title', { automatic: true });
    expect(manager.find(chat.id)?.name).toBe('Plan title');
    manager.rename(chat.id, 'Plan title');
    manager.rename(chat.id, 'Changed plan title', { automatic: true });
    expect(manager.find(chat.id)?.name).toBe('Plan title');
    const restarted = new WorkspaceManager(new WorkspaceStore(home));
    await restarted.refresh();
    restarted.rename(chat.id, 'Another automatic title', { automatic: true });
    await restarted.refresh();
    expect(restarted.find(chat.id)?.name).toBe('Plan title');
  });

  it('cuts a long name to what invites and handoffs carry, without splitting an emoji', () => {
    expect(wsWireName('short')).toBe('short');
    expect(wsWireName('x'.repeat(200))).toBe('x'.repeat(WS_NAME_MAX));
    // 79 units, then a two-unit character that would end at 81: it is left out whole.
    const cut = wsWireName(`${'x'.repeat(79)}\u{1F433}tail`);
    expect(cut).toBe('x'.repeat(79));
    expect(cut.length).toBeLessThanOrEqual(WS_NAME_MAX);
    const name = wsWireName('\u{1F433}'.repeat(60));
    expect(name).toBe('\u{1F433}'.repeat(40));
    expect(WsInviteBody.shape.ws.shape.name.safeParse(name).success).toBe(true);
    expect(WsHandoffBody.shape.ws.shape.name.safeParse(name).success).toBe(true);
  });
});
