import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repairChatTitles } from '../src/workspaces/main-migration.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { WorkspaceRecord } from '../src/workspaces/types.js';

describe('chat titles saved with a cut image link are repaired (#687)', () => {
  it('the records are repaired and saved once, when a manager starts', () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-chat-title-')));
    const store = new WorkspaceStore(path.join(base, 'home'));
    const chat = (id: string, name: string): WorkspaceRecord => ({ id, projectRoot: base, name, path: base, kind: 'chat', createdAt: 1 });
    store.saveRecords([chat('chat-a', '[📎 image 1 (png, 50K)](klaud-attachment'), chat('chat-b', 'Fine title')]);
    new WorkspaceManager(store);
    expect(store.loadRecords().map((r) => r.name)).toEqual(['Image', 'Fine title']);
    // Nothing to repair: the same records come back.
    const records = store.loadRecords();
    expect(repairChatTitles(store, records)).toEqual(records);
  });
});
