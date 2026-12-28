import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type FactoryMailbox } from '../src/factory/mailbox.js';
import { FactoryHere } from '../src/factory/service.js';
import { type Identity, generateIdentity } from '../src/net/crypto.js';
import { MAIL_LABEL, sha256Hex } from '../src/net/mailbox/handler.js';
import { meshKeys, signText } from '../src/net/mesh/keys.js';

/** BLG-1561: the factory keeps sealed mail for its members, and only for them. */

const tmp = (name: string): string => mkdtempSync(path.join(os.tmpdir(), `beluga-factory-mail-${name}-`));

async function factoryWith(...people: Identity[]): Promise<{ here: FactoryHere; home: string; log: string[] }> {
  const home = tmp('home');
  const log: string[] = [];
  const here = new FactoryHere({
    home,
    about: () => ({ id: 'f'.repeat(64), name: 'build-box' }) as never,
    node: async () => {
      throw new Error('no network here');
    },
    version: 'test',
    cutOff: () => undefined,
    state: () => ({ projects: [], approvals: [], askers: {} }) as never,
    log: (line) => log.push(line),
  });
  for (const [i, p] of people.entries()) here.members.join((await meshKeys(p)).card, `member${i}`, i === 0 ? 'admin' : 'member');
  return { here, home, log };
}

const put = async (from: Identity, to: string, id: string, sealed = `{"sealed":"${id}"}`) => ({ id, from: from.peerId, key: from.publicKey, sealed, sig: signText(from, MAIL_LABEL, `put:${to}:${id}:${await sha256Hex(sealed)}`) });
const take = (who: Identity, box = who.peerId) => {
  const at = Date.now();
  return { key: who.publicKey, at, sig: signText(who, MAIL_LABEL, `take:${box}:${at}`) };
};
const done = (who: Identity, ids: string[]) => {
  const at = Date.now();
  return { key: who.publicKey, at, ids, sig: signText(who, MAIL_LABEL, `done:${who.peerId}:${at}:${ids.join(',')}`) };
};

describe('the factory’s mailbox', () => {
  it('keeps mail from a member for a member, and refuses everyone else', async () => {
    const ata = generateIdentity();
    const kay = generateIdentity();
    const out = generateIdentity();
    const { here } = await factoryWith(ata, kay);
    const mail = here.mail;

    // A non-member can't leave mail, nor can a member leave mail for someone who isn't one.
    expect((await mail.handle(out.peerId, '', kay.peerId, await put(out, kay.peerId, 'mail-out1'))).status).toBe(403);
    expect((await mail.handle(ata.peerId, '', out.peerId, await put(ata, out.peerId, 'mail-out2'))).status).toBe(403);
    // A member can't leave mail signed as someone else, and a bad signature is refused.
    expect((await mail.handle(ata.peerId, '', kay.peerId, await put(out, kay.peerId, 'mail-out3'))).status).toBe(403);
    const forged = { ...(await put(ata, kay.peerId, 'mail-bad1')), sealed: '{"changed":1}' };
    expect((await mail.handle(ata.peerId, '', kay.peerId, forged)).status).toBe(403);
    expect(mail.total().items).toBe(0);

    expect((await mail.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, 'mail-0001'))).status).toBe(200);
    // The same mail twice is kept once.
    expect((await mail.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, 'mail-0001'))).body.kept).toBe(true);
    expect(mail.total()).toEqual({ items: 1, bytes: '{"sealed":"mail-0001"}'.length });

    // Only kay takes or clears kay's mail: not ata over ata's link, not ata with kay's box named.
    expect((await mail.handle(ata.peerId, 'take', kay.peerId, take(ata, kay.peerId))).status).toBe(403);
    expect((await mail.handle(kay.peerId, 'take', kay.peerId, take(ata, kay.peerId))).status).toBe(403);
    expect((await mail.handle(ata.peerId, 'done', kay.peerId, done(ata, ['mail-0001']))).status).toBe(403);
    expect(mail.total().items).toBe(1);
    const got = await mail.handle(kay.peerId, 'take', kay.peerId, take(kay));
    expect((got.body.mail as Array<{ id: string }>).map((m) => m.id)).toEqual(['mail-0001']);
    expect((await mail.handle(kay.peerId, 'done', kay.peerId, done(kay, ['mail-0001']))).status).toBe(200);
    expect(mail.total().items).toBe(0);
  });

  it('deletes a removed member’s mail', async () => {
    const ata = generateIdentity();
    const kay = generateIdentity();
    const { here } = await factoryWith(ata, kay);
    await here.mail.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, 'mail-0002'));
    await here.mail.handle(kay.peerId, '', ata.peerId, await put(kay, ata.peerId, 'mail-0003'));
    expect(here.mail.total().items).toBe(2);
    // The factory's own terminal (an admin) removes kay: kay's box is gone, ata's stays.
    here.remove(kay.peerId);
    expect(here.mail.total().items).toBe(1);
    expect((await here.mail.handle(kay.peerId, 'take', kay.peerId, take(kay))).status).toBe(403);
    expect(((await here.mail.handle(ata.peerId, 'take', ata.peerId, take(ata))).body.mail as unknown[]).length).toBe(1);
  });

  it('caps a box: its oldest mail goes first', async () => {
    const ata = generateIdentity();
    const kay = generateIdentity();
    const { here } = await factoryWith(ata, kay);
    const capped = new (here.mail.constructor as typeof FactoryMailbox)({ dir: tmp('cap'), isMember: () => true, boxMaxBytes: 100 });
    for (let i = 0; i < 5; i++) await capped.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, `mail-c${i}000`, `{"s":"${'x'.repeat(30)}${i}"}`));
    const got = await capped.handle(kay.peerId, 'take', kay.peerId, take(kay));
    expect((got.body.mail as Array<{ id: string }>).map((m) => m.id)).toEqual(['mail-c3000', 'mail-c4000']);
  });
});
