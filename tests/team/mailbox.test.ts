import { afterEach, describe, expect, it } from 'vitest';
import { generateIdentity } from '../../src/net/crypto.js';
import { MAIL_LABEL, MAIL_TTL_MS, MAX_FROM_ONE, memoryMailboxes, sha256Hex } from '../../src/net/mailbox/handler.js';
import { signText } from '../../src/net/mesh/keys.js';
import { type Crowd } from '../mesh/helpers.js';
import { type TeamMac } from './helpers.js';

/** BLG-272: when two teammates are never online at the same time, the mailbox carries what waited. */

let net: Crowd | undefined;
const macs: TeamMac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

const post = (url: string, body: unknown) => ({ url, init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } });

describe('the mailbox itself', () => {
  it('keeps signed mail for its owner only, deletes it when told, and forgets it after 7 days', async () => {
    let now = 1_000_000;
    const mb = memoryMailboxes(() => now);
    const ata = generateIdentity();
    const kay = generateIdentity();
    const put = (from = ata, id = 'mail-0001', sealed = '{"sealed":1}', sig = signText(from, MAIL_LABEL, `put:${kay.peerId}:${id}:${''}`)) => post(`https://m/v1/mail/${kay.peerId}`, { id, from: from.peerId, key: from.publicKey, sealed, sig });
    const signedPut = async (id: string, from = ata) => {
      const sealed = `{"n":"${id}"}`;
      return put(from, id, sealed, signText(from, MAIL_LABEL, `put:${kay.peerId}:${id}:${await sha256Hex(sealed)}`));
    };
    const call = async (r: { url: string; init: RequestInit }) => mb.fetch(r.url, r.init);
    const take = (who = kay) => call(post(`https://m/v1/mail/${kay.peerId}/take`, { key: who.publicKey, at: now, sig: signText(who, MAIL_LABEL, `take:${kay.peerId}:${now}`) }));

    expect((await call(put())).status).toBe(403);
    expect((await call(await signedPut('mail-0001'))).status).toBe(200);
    // A key that isn't the sender's own.
    const forged = await signedPut('mail-0002', kay);
    expect((await call({ ...forged, init: { ...forged.init, body: JSON.stringify({ ...JSON.parse(forged.init.body as string), from: ata.peerId }) } })).status).toBe(403);
    // Nobody else takes kay's mail.
    expect((await take(ata)).status).toBe(403);
    const got = (await (await take()).json()) as { mail: Array<{ id: string; from: string }> };
    expect(got.mail.map((m) => [m.id, m.from])).toEqual([['mail-0001', ata.peerId]]);
    const done = (ids: string[]) => call(post(`https://m/v1/mail/${kay.peerId}/done`, { key: kay.publicKey, at: now, ids, sig: signText(kay, MAIL_LABEL, `done:${kay.peerId}:${now}:${ids.join(',')}`) }));
    expect((await done(['mail-0001'])).status).toBe(200);
    expect(((await (await take()).json()) as { mail: unknown[] }).mail).toEqual([]);

    // Old mail goes, and one sender can't fill the box.
    await call(await signedPut('mail-0003'));
    now += MAIL_TTL_MS + 1;
    expect(((await (await take()).json()) as { mail: unknown[] }).mail).toEqual([]);
    for (let i = 0; i < MAX_FROM_ONE; i++) await call(await signedPut(`fill-${String(i).padStart(4, '0')}`));
    expect((await call(await signedPut('fill-over'))).status).toBe(507);
  });
});
