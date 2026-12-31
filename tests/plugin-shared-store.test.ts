import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_KEY, type Rec, SharedStore, versionOf } from '../src/plugins/team/shared-store.js';

/** What a plugin shares, copy by copy: the same everywhere in the end, and nobody's words lost or said twice. */

const ana = { id: 'ana', name: 'Ana' };
const bob = { id: 'bob', name: 'Bob' };
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const file = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-shared-'));
  dirs.push(d);
  return path.join(d, 's.json');
};
const values = (s: SharedStore, key: string): unknown[] => s.older(key).map((r) => r.v);

describe('copies of what a plugin shares', () => {
  it('knows a copy that is far behind from one that was changed at the same time', () => {
    const [a, b] = [new SharedStore(undefined), new SharedStore(undefined)];
    b.take(a.set('k', 'v0', ana));
    let last!: Rec;
    for (let i = 1; i <= 40; i++) last = a.set('k', `v${i}`, ana);
    expect(b.take(last)).toEqual({ won: true });
    const [mine, theirs] = [b.set('k', 'from bob', bob), a.set('k', 'from ana', ana)];
    expect(b.take(theirs).lost?.v).toBe('from ana');
    expect(a.take(mine)).toMatchObject({ won: true });
    expect([a.get('k')!.v, b.get('k')!.v]).toEqual(['from bob', 'from bob']);
    expect([values(a, 'k'), values(b, 'k')]).toEqual([['from ana'], ['from ana']]);
  });

  it('settles one person’s two computers too, whoever hears of it first', () => {
    const [one, two, other] = [new SharedStore(undefined), new SharedStore(undefined), new SharedStore(undefined)];
    const [x, y] = [one.set('k', 1, ana), two.set('k', 2, ana)];
    expect(versionOf(x)).not.toBe(versionOf(y));
    expect(one.digest()).not.toBe(two.digest());
    for (const r of two.missingIn(one.versions())) one.take(r);
    for (const r of one.missingIn(two.versions())) two.take(r);
    other.take(y);
    other.take(x);
    expect(new Set([one, two, other].map((s) => s.get('k')!.v)).size).toBe(1);
    expect(new Set([one, two, other].map((s) => s.digest())).size).toBe(1);
  });

  it('says a lost value once, also when it keeps no more of them', () => {
    let now = 1000;
    const s = new SharedStore(undefined, () => now);
    s.set('k', 'top', { id: 'zoe', name: 'Zoe' });
    const loser = (i: number, at: number): Rec => ({ k: 'k', v: `lost ${i}`, l: 1, a: 'ana', n: 'Ana', at, d: `copy${i}` });
    for (let i = 0; i < 5; i++) expect(s.take(loser(i, 500 + i)).lost).toBeDefined();
    now += 1;
    // Older than all five: not kept, so not told on, now or the next time it comes.
    expect(s.take(loser(9, 1))).toEqual({ won: false });
    expect(s.take(loser(9, 1))).toEqual({ won: false });
    expect(s.older('k')).toHaveLength(5);
  });

  it('is there after a start, with a claim on the longest key, and one bad line takes only itself', () => {
    const f = file();
    const s = new SharedStore(f);
    s.set('card', 'kept', ana);
    s.set(`~claim/${'x'.repeat(MAX_KEY)}`, { until: 1 }, ana);
    s.flush();
    expect(new SharedStore(f).versions().size).toBe(2);
    const raw = JSON.parse(readFileSync(f, 'utf8')) as { recs: unknown[] };
    writeFileSync(f, JSON.stringify({ ...raw, recs: [{ k: '' }, ...raw.recs] }));
    expect(new SharedStore(f).get('card')?.v).toBe('kept');
  });

  it('a cleared copy is a new one: what it writes is never taken for what it wrote before', () => {
    const [a, b] = [new SharedStore(undefined), new SharedStore(undefined)];
    b.take(a.set('k', 'before', ana));
    const cleared = new SharedStore(undefined);
    const after = cleared.set('k', 'after', ana);
    b.take(after);
    for (const r of b.missingIn(cleared.versions())) cleared.take(r);
    expect(cleared.get('k')!.v).toBe(b.get('k')!.v);
    expect([...values(b, 'k'), b.get('k')!.v].sort()).toEqual(['after', 'before']);
  });
});
