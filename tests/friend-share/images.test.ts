import { mkdtempSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ATTACHMENT_SCHEME, chipText, registerAttachment } from '../../src/core/attachments.js';
import { createDemoWorkspaces } from '../../src/demo.js';
import { HANDLERS } from '../../src/ipc/handlers.js';
import { type Crowd, SLOW, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Mac, mac } from './helpers.js';

/** An image pasted in a chat shared with a friend over the network shows for them too, either way. */

let net: Crowd | undefined;
const macs: Mac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f0a1d50000000049454e44ae426082', 'hex');

/** Paste an image in `channel` on this Mac, as the composer does; returns the file its link names. */
async function paste(m: Mac, channel: string): Promise<string> {
  const file = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-paste-'))), `${m.name}-${Date.now()}.png`);
  writeFileSync(file, PNG);
  const a = registerAttachment(file, statSync(file).size);
  const text = await HANDLERS['attachments.expand'](m.session, `look ${chipText(a.n)}`, channel, undefined, undefined);
  const link = new RegExp(`\\(${ATTACHMENT_SCHEME}${m.id}/([^)]+)\\)`).exec(text);
  expect(link, text).not.toBeNull();
  return link![1]!;
}

const read = (m: Mac, owner: string, file: string) => HANDLERS['attachments.read'](m.session, owner, file);

describe('an image pasted in a chat shared with a friend', () => {
  it('reaches the owner from the friend, and the friend from the owner, and nobody else', async () => {
    net = await crowd();
    const workspaces = await createDemoWorkspaces();
    const chat = await workspaces.createStandaloneChat('trip plans', realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-chat-'))));
    const ata = await mac(net, 'ata', { workspaces });
    const kay = await mac(net, 'kay');
    const lu = await mac(net, 'lu');
    macs.push(ata, kay, lu);
    await befriend(ata.person, kay.person);
    await befriend(kay.person, lu.person);
    ata.session.sharing.shareWithFriend({ peerId: kay.id, workspaceId: chat.id, role: 'contribute' });
    await settle(() => kay.store.getState().shared.some((w) => w.id === chat.id));
    const channel = `ws:${chat.id}`;

    // kay pastes in ata's chat: ata sees it.
    const fromKay = await paste(kay, channel);
    expect(Buffer.from((await read(ata, kay.id, fromKay)).data, 'base64').equals(PNG)).toBe(true);

    // ata pastes in their own chat: kay sees it.
    const fromAta = await paste(ata, channel);
    expect(Buffer.from((await read(kay, ata.id, fromAta)).data, 'base64').equals(PNG)).toBe(true);

    // lu is kay's friend but not in the chat: kay's image stays closed to them.
    await expect(read(lu, kay.id, fromKay)).rejects.toThrow();
  }, 60_000 * SLOW);
});
