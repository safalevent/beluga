import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRoomBridge } from '../../src/core/agent-bridge.js';
import { type Crowd, SLOW, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Mac, mac } from './helpers.js';

/** BLG-1246: send_file reaches a friend who isn't in your room (the owner of a worktree they shared with you), over the network. */

let net: Crowd | undefined;
const macs: Mac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

const tmp = (name: string): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-sf-${name}-`)));

describe('send_file to a friend outside the room', () => {
  it('offers it over their link; they save it once they say yes', async () => {
    net = await crowd();
    const kay = await mac(net, 'kay');
    const fati = await mac(net, 'fati', { downloadDir: tmp('fati-dl') });
    macs.push(kay, fati);
    await befriend(kay.person, fati.person);
    expect(kay.store.getState().peers.some((p) => p.peerId === fati.id)).toBe(false);
    const file = path.join(tmp('kay'), 'slides.md');
    writeFileSync(file, '# Defense slides\n');

    const bridge = createRoomBridge(kay.session, () => '/tmp');
    await expect(bridge.sendFile('fati', file)).resolves.toMatch(/^Offered slides\.md/);
    await settle(() => fati.store.getState().approvals.length > 0 || undefined);
    expect(fati.store.getState().approvals[0]!.title).toMatch(/^kay wants to send you slides\.md \(\d+ KB\)\. Allow\?$/);
    fati.session.answerApproval('yes');

    const dl = fati.session['opts'].downloadDir as string;
    const saved = await settle(() => {
      if (!existsSync(dl)) return undefined;
      // Wait for the file under its real name: the hidden ".slides.md.<id>.beluga-part" next to it
      // is the transfer still filling (BLG-1294), and it gets this name only once its hash checks out.
      const files = readdirSync(dl, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name === 'slides.md');
      return files.length ? path.join(files[0]!.parentPath, files[0]!.name) : undefined;
    });
    expect(readFileSync(saved, 'utf8')).toBe('# Defense slides\n');
  }, 60_000 * SLOW);

  it('never lets a friend read your other shares through a file offer', async () => {
    net = await crowd();
    const kay = await mac(net, 'kay');
    const fati = await mac(net, 'fati');
    macs.push(kay, fati);
    await befriend(kay.person, fati.person);
    // A folder kay shares with the room, not with fati: fati can't fetch from it over the link.
    const dir = tmp('kay-room');
    writeFileSync(path.join(dir, 'notes.txt'), 'private');
    kay.session.shareFolder(dir, false);
    const share = kay.store.getState().myShares.find((s) => s.root === dir)!.name;
    await expect(fati.session.readFile({ owner: kay.id, share, path: 'notes.txt' })).rejects.toThrow();
  }, 60_000 * SLOW);
});
