import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ATTACHMENT_SCHEME, ATTACHMENT_SHARE, roomAttachmentsDir } from '../src/core/attachments.js';
import { openLinkedImage } from '../src/core/linked-images.js';
import type { Session } from '../src/core/session.js';
import type { Body } from '../src/protocol.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'beluga-linked-'));
  vi.stubEnv('BELUGA_HOME', home);
  mkdirSync(path.join(home, 'attachments'), { recursive: true });
  for (const f of ['shown.png', 'private.png']) writeFileSync(path.join(home, 'attachments', f), 'x');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const link = (file: string): string => `[image](${ATTACHMENT_SCHEME}me/${file})`;

it('an image sent before the chat was shared opens for the friend in it, and for nobody else', () => {
  const served: string[] = [];
  const session = {
    selfId: 'me',
    // Said before this start: only in the saved conversation. The friend names another of your images themselves.
    store: { getState: () => ({ members: { w1: { friend: 'contribute' } }, log: [{ type: 'chat', channel: 'ws:w1', from: 'friend', text: link('private.png') }] }) },
    workspaces: { manager: { loadHistory: () => [{ type: 'chat', channel: 'ws:w1', from: 'me', text: link('shown.png') }] } },
    shareService: { canAccess: () => false },
    serveFolder: (_n: string, _r: string, to: string[]) => void served.push(...to),
  } as unknown as Session;
  const ask = (from: string, file: string): void => openLinkedImage(session, from, { kind: 'fs_fetch', reqId: 'r', share: ATTACHMENT_SHARE, path: file, offset: 0 } as Body);

  ask('stranger', 'shown.png');
  ask('friend', 'private.png');
  expect(served).toEqual([]);
  expect(existsSync(roomAttachmentsDir())).toBe(false);

  ask('friend', 'shown.png');
  expect(served).toEqual(['friend']);
  expect(existsSync(path.join(roomAttachmentsDir(), 'shown.png'))).toBe(true);
});
