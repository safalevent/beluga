import { randomBytes } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { fetchPicture } from '../../src/core/downloads.js';
import { remoteScratch } from '../../src/core/friend-share/scratch.js';
import { createDemoWorkspaces } from '../../src/demo.js';
import { encodeImage } from '../../src/image/shrink.js';
import { shareNameOf } from '../../src/shared/share-names.js';
import { type Crowd, SLOW, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Mac, mac } from './helpers.js';

/** BLG-1968: what a friend sees of a chat's files, two simulated computers on a local testnet. */

let net: Crowd | undefined;
const macs: Mac[] = [];
afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

/** Noise, so it stays big as a PNG. */
const bigPng = (): Buffer => encodeImage({ width: 1000, height: 600, data: new Uint8Array(randomBytes(1000 * 600 * 4)) }, 'png');

it('a friend gets the Scratch of the worktree a chat works in, small first, and nothing else of it', async () => {
  net = await crowd();
  const workspaces = await createDemoWorkspaces();
  const ata = await mac(net, 'ata', { workspaces });
  const kay = await mac(net, 'kay');
  macs.push(ata, kay);
  await befriend(ata.person, kay.person);

  const project = workspaces.list.find((p) => p.name === 'bob-api')!;
  const chat = await workspaces.createChat('chats', 'Clip');
  await ata.session.workspaces!.refresh();
  ata.session.sharing.shareWithFriend({ peerId: kay.id, workspaceId: chat.id, role: 'view' });
  await settle(() => kay.store.getState().shared.some((w) => w.id === chat.id));

  // Shared first, then its agent gets a worktree and saves there.
  const { wt } = await workspaces.attachWorktree(chat.id, 'pitch', { project: project.id });
  await ata.session.workspaces!.refresh();
  const scratch = path.join(wt.path, '.beluga/scratch');
  mkdirSync(scratch, { recursive: true });
  const png = bigPng();
  writeFileSync(path.join(scratch, 'field.png'), png);
  if (process.platform !== 'win32') symlinkSync(path.join(wt.path, 'package.json'), path.join(scratch, 'out.json'));

  const seen = await remoteScratch(ata.id, chat.id, (at, o) => kay.session.listFiles(at, o));
  expect(seen.files.map((f) => f.path)).toContain('.beluga/scratch/field.png');

  const at = { owner: ata.id, share: shareNameOf(chat.id), path: '.beluga/scratch/field.png' };
  const small = await kay.session.files.readImageFile(at, true);
  expect(small.preview).toMatchObject({ size: png.length, w: 1000, h: 600 });
  expect(small.bytes.length).toBeLessThan(png.length / 4);
  expect((await kay.session.files.readImageFile(at)).bytes.equals(png)).toBe(true);

  await expect(kay.session.files.readFile({ ...at, path: 'package.json' })).rejects.toThrow(/only its Scratch/);
  if (process.platform !== 'win32') await expect(kay.session.files.readFile({ ...at, path: '.beluga/scratch/out.json' })).rejects.toThrow();

  // Not shared any more: said, never shown as an empty folder.
  ata.session.sharing.unshareFriend({ peerId: kay.id, workspaceId: chat.id });
  await expect(remoteScratch(ata.id, chat.id, (a, o) => kay.session.listFiles(a, o))).rejects.toThrow();
}, 60_000 * SLOW);

it('an owner on an older Beluga sends the picture whole, and two come at a time', async () => {
  const whole = Buffer.from('whole picture');
  let now = 0;
  let most = 0;
  const older = async (_to: string, body: { offset?: number }): Promise<never> => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 5));
    now--;
    return { data: whole.subarray(body.offset).subarray(0, 5).toString('base64'), offset: body.offset, total: whole.length } as never;
  };
  const got = await Promise.all(Array.from({ length: 5 }, () => fetchPicture({ owner: 'o', share: 's', path: 'a.png' }, older as never, 1000, true)));
  expect(got.every((g) => g.bytes.equals(whole) && !g.preview)).toBe(true);
  expect(most).toBe(2);
});
