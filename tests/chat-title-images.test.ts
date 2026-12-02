import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { slugify } from '../src/agent/namer.js';
import { chatTitleFrom, repairedChatTitle, withoutImageLinks } from '../src/shared/attachment-links.js';
import { chatTitleOf, repairChatTitles } from '../src/workspaces/main-migration.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { WorkspaceRecord } from '../src/workspaces/types.js';

/**
 * #687: a chat whose first message starts with a pasted image was titled with the image's link,
 * cut at 40 characters ("[📎 image 1 (png, 50K)](klaud-attachment"). Titles and worktree names
 * are made from the message's words; a message of only images is titled "Image".
 */

const link = (n: number) => `[📎 image ${n} (png, 50K)](klaud-attachment:peer-abc123/1765432100000-a1b2c3d4.png)`;

describe('a chat title from a first message with images (#687)', () => {
  it('leaves the image links out and keeps the words', () => {
    expect(chatTitleFrom(`${link(1)} why does the sidebar look like this?`)).toBe('why does the sidebar look like this?');
    expect(chatTitleFrom(`Look at ${link(1)} and ${link(2)}\n please`)).toBe('Look at and please');
  });

  it('is "Image" for a message of only images, the fallback for an empty one', () => {
    expect(chatTitleFrom(link(1))).toBe('Image');
    expect(chatTitleFrom(`${link(1)}\n${link(2)}`, 'From my phone')).toBe('Image');
    expect(chatTitleFrom('   ', 'From my phone')).toBe('From my phone');
  });

  it('still cuts plain words at 40 characters', () => {
    expect(chatTitleFrom('x'.repeat(80))).toHaveLength(40);
    expect(chatTitleFrom('  What\nis   this? ')).toBe('What is this?');
  });

  it('a chat moved from a main conversation is named the same way', () => {
    expect(chatTitleOf([{ type: 'chat', byAgent: false, text: `${link(1)} fix this layout` }])).toBe('fix this layout');
    expect(chatTitleOf([{ type: 'chat', byAgent: false, text: link(1) }])).toBe('Image');
  });

  it('a worktree named from it has no link words in its name', () => {
    expect(slugify(`${link(1)} fix the broken sidebar title`)).toBe('fix-broken-sidebar-title');
    expect(withoutImageLinks(`${link(1)}  hi`)).toBe('hi');
  });
});

describe('chat titles saved with a cut image link are repaired (#687)', () => {
  it('a cut link becomes "Image", or the words before it', () => {
    expect(repairedChatTitle('[📎 image 1 (png, 50K)](klaud-attachment')).toBe('Image');
    expect(repairedChatTitle('[📎 image 1 (png, 50K)](kl')).toBe('Image');
    expect(repairedChatTitle('[📎 image 1 (pn')).toBe('Image');
    expect(repairedChatTitle('Look at this [📎 image 1 (png, 50K)](kla')).toBe('Look at this');
  });

  it('leaves every other title alone', () => {
    for (const t of ['Fix the login', '📎 notes', 'a [link](https://x.y)', 'Image']) expect(repairedChatTitle(t)).toBe(t);
  });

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
