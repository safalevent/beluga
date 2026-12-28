import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ownIds } from '../../src/core/team/own-ids.js';
import { TeamRosters, mergeRoster } from '../../src/core/team/roster.js';
import { generateIdentity, saveIdentity } from '../../src/net/crypto.js';
import { type Crowd } from '../mesh/helpers.js';
import { type TeamMac } from './helpers.js';

/** BLG-510: a team is one group: everyone sees everyone, any of them invites, leaving goes for all. */

let net: Crowd | undefined;
const macs: TeamMac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

describe('the roster', () => {
  it('keeps the newer line, leaving on a tie, and never a word about me', () => {
    const self = 's'.repeat(32);
    const ata = 'a'.repeat(32);
    const on = { peerId: ata, name: 'ata', since: 1, on: true, at: 5 };
    const r1 = mergeRoster({}, [on], self).roster;
    expect(mergeRoster(r1, [{ ...on, on: false, at: 4 }], self).won).toEqual([]);
    expect(mergeRoster(r1, [{ ...on, on: false, at: 5 }], self).roster[ata]?.on).toBe(false);
    expect(mergeRoster(r1, [{ peerId: self, name: 'me', since: 1, on: false, at: 99 }], self).won).toEqual([]);
  });
});

describe('my own former ids (BLG-1478)', () => {
  it('are never my teammates: not listed, not merged in, and dropped from the saved roster', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'own-ids-'));
    try {
      const self = 's'.repeat(32);
      const kay = 'k'.repeat(32);
      const before = generateIdentity();
      saveIdentity(path.join(dir, 'identity-before-enrol.json'), before);
      mkdirSync(path.join(dir, 'accounts', 'p'.repeat(32)), { recursive: true });
      const mine = ownIds(dir, self);
      expect([...mine].sort()).toEqual([before.peerId, 'p'.repeat(32), self].sort());

      const line = (peerId: string, name: string) => ({ peerId, name, since: 1, on: true, at: 1 });
      const rosters = new TeamRosters(dir);
      rosters.put('pa', line(before.peerId, 'Theo'));
      rosters.put('pa', line(kay, 'Kayra'));
      expect(rosters.members('pa', mine).map((m) => m.name)).toEqual(['Kayra']);
      expect(rosters.merge('pa', [line('p'.repeat(32), 'Old me')], mine)).toEqual([]);

      rosters.dropOwn(mine, self);
      expect(Object.keys(new TeamRosters(dir).of('pa'))).toEqual([kay]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
