import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type Crowd, SLOW, befriend, crowd } from '../mesh/helpers.js';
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
