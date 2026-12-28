import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Crowd, befriend, crowd, settle } from './helpers.js';

describe('a friend renames', () => {
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 30_000);
  afterAll(async () => {
    await net?.close();
  });

  it('their record follows the name they go by now, at once', async () => {
    const kay = await net.add('fnA1');
    const safa = await net.add('safal');
    await befriend(kay, safa);
    expect(kay.friend(safa.identity.peerId)?.name).toBe('safal');
    safa.mesh.rename('Safa Levent');
    await settle(() => kay.friend(safa.identity.peerId)?.name === 'Safa Levent');
    // It's kept: the next start knows them by it too.
    await kay.stop();
    await kay.start();
    expect(kay.friend(safa.identity.peerId)?.name).toBe('Safa Levent');
  }, 60_000);

  it("never takes on another friend's name", async () => {
    const kay = await net.add('fnB1');
    const theo = await net.add('Theo');
    const other = await net.add('fnB3');
    await befriend(kay, theo);
    await befriend(kay, other);
    other.mesh.rename('theo');
    other.mesh.rename('Not Theo');
    await settle(() => kay.friend(other.identity.peerId)?.name === 'Not Theo');
    other.mesh.rename(' T-H-E-O ');
    // The one before it came through; this one stays out.
    await new Promise((r) => setTimeout(r, 300));
    expect(kay.friend(other.identity.peerId)?.name).toBe('Not Theo');
    expect(kay.friend(theo.identity.peerId)?.name).toBe('Theo');
  }, 60_000);
});
