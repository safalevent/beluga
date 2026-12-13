import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdtempSync, openSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store, type TransferAsk, initialState } from '../../src/core/store.js';
import { sha256OfFile } from '../../src/core/transfer/partial.js';
import { FatalTransferError, type Piece, TransferCancelled } from '../../src/core/transfer/pull.js';
import { type AskAnswer, TransferRegistry } from '../../src/core/transfer/registry.js';
import { GB, MB } from '../../src/shared/transfer-policy.js';

const CHUNK = 256 * 1024;
const PEER = 'mia-peer-0001';

/** A file on "their" Mac, and its pieces as their Beluga serves them (each with its SHA-256). */
function sender(file: string): {
  fetch: (offset: number) => Promise<Piece>;
  asked: number[];
} {
  const size = statSync(file).size;
  const asked: number[] = [];
  return {
    asked,
    fetch: async (offset) => {
      asked.push(offset);
      const buf = Buffer.alloc(Math.min(CHUNK, size - offset));
      const fd = openSync(file, 'r');
      readSync(fd, buf, 0, buf.length, offset);
      closeSync(fd);
      return {
        bytes: buf,
        sha: createHash('sha256').update(buf).digest('hex'),
        eof: offset + buf.length >= size,
      };
    },
  };
}

function bigFile(dir: string, bytes: number, name = 'build.zip'): string {
  const file = path.join(dir, name);
  const fd = openSync(file, 'w');
  const block = randomBytes(4 * MB);
  for (let at = 0; at < bytes; at += block.length) writeFileSync(fd, block.subarray(0, Math.min(block.length, bytes - at)));
  closeSync(fd);
  return file;
}

interface Asked {
  readonly info: TransferAsk;
  readonly title: string;
}

function setup(answer: AskAnswer = 'yes', free = 1e13) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'blg-transfer-'));
  const store = new Store(initialState('test'));
  const asked: Asked[] = [];
  const ended: string[] = [];
  const make = (): TransferRegistry =>
    new TransferRegistry({
      store,
      dir: path.join(root, 'transfers'),
      askUser: async (info, title) => {
        asked.push({ info, title });
        return answer;
      },
      free: async () => free,
      retryDelaysMs: [5, 10, 20],
      ended: (_c, text) => void ended.push(text),
    });
  return {
    root,
    store,
    asked,
    ended,
    reg: make(),
    make,
    theirs: path.join(root, 'theirs'),
    mine: path.join(root, 'mine'),
  };
}

const source = (ref = 'ref-0000001') => ({
  kind: 'gateway' as const,
  taskId: 't_abcdefghijk',
  ref,
});

describe('a big file in one piece (BLG-1294)', () => {
  it('a 100 MB file arrives as one file with a matching SHA-256, never at its final path before it checks out', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 100 * MB);
    const sha = await sha256OfFile(file);
    const s = sender(file);
    const target = path.join(t.mine, 'build.zip');
    let sawPartialOnly = false;
    const got = await t.reg.receive({
      peer: PEER,
      peerName: 'Mia',
      name: 'build.zip',
      size: 100 * MB,
      sha256: sha,
      source: source(),
      dir: t.mine,
      chunk: CHUNK,
      fetch: async (offset) => {
        // Half way: only the hidden partial file is there.
        if (offset === 50 * MB) sawPartialOnly = !existsSync(target) && readdirSync(t.mine).some((n) => n.endsWith('.beluga-part'));
        return s.fetch(offset);
      },
    });
    expect(got).toBe(target);
    expect(sawPartialOnly).toBe(true);
    expect(statSync(got).size).toBe(100 * MB);
    expect(await sha256OfFile(got)).toBe(sha);
    // One file, no parts left behind, no journal.
    expect(readdirSync(t.mine)).toEqual(['build.zip']);
    expect(readdirSync(path.join(t.root, 'transfers')).filter((n) => n.startsWith('x_'))).toEqual([]);
    const shown = t.store.getState().transfers.at(-1)!;
    expect(shown).toMatchObject({
      status: 'done',
      received: 100 * MB,
      total: 100 * MB,
      savedTo: got,
      from: 'Mia',
    });
  }, 60_000);

  it('a damaged file is never kept, and a damaged piece is asked for again', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 2 * MB, 'a.bin');
    const s = sender(file);
    let spoiled = false;
    const got = await t.reg.receive({
      peer: PEER,
      peerName: 'Mia',
      name: 'a.bin',
      size: 2 * MB,
      sha256: await sha256OfFile(file),
      source: source(),
      dir: t.mine,
      chunk: CHUNK,
      fetch: async (offset) => {
        const p = await s.fetch(offset);
        // The first try of one piece comes back flipped: its own hash catches it.
        if (offset === CHUNK && !spoiled) {
          spoiled = true;
          const bad = Buffer.from(p.bytes);
          bad[0] = bad[0]! ^ 0xff;
          return { ...p, bytes: bad };
        }
        return p;
      },
    });
    expect(await sha256OfFile(got)).toBe(await sha256OfFile(file));
    await expect(
      t.reg.receive({
        peer: PEER,
        peerName: 'Mia',
        name: 'b.bin',
        size: 2 * MB,
        sha256: '0'.repeat(64),
        source: source('ref-0000002'),
        dir: t.mine,
        chunk: CHUNK,
        fetch: s.fetch,
      }),
    ).rejects.toThrow(/checksum mismatch/);
    expect(existsSync(path.join(t.mine, 'b.bin'))).toBe(false);
    expect(readdirSync(t.mine).some((n) => n.includes('beluga-part'))).toBe(false);
  });
});

describe('resume (BLG-1294)', () => {
  it('cutting the network mid-transfer and restoring it resumes from the last good piece', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 8 * MB);
    const s = sender(file);
    const cutAt = 3 * MB;
    let down = true;
    let failures = 0;
    const statuses = new Set<string>();
    const off = t.store.subscribe(() => statuses.add(t.store.getState().transfers.at(-1)?.status ?? ''));
    const got = await t.reg.receive({
      peer: PEER,
      peerName: 'Mia',
      name: 'build.zip',
      size: 8 * MB,
      sha256: await sha256OfFile(file),
      source: source(),
      dir: t.mine,
      chunk: CHUNK,
      window: 1,
      fetch: async (offset) => {
        if (offset >= cutAt && down) {
          // The link is down for a few tries, then comes back.
          if (++failures >= 4) down = false;
          throw new Error('Not connected');
        }
        return s.fetch(offset);
      },
    });
    off();
    expect(await sha256OfFile(got)).toBe(await sha256OfFile(file));
    // Nothing before the cut was asked for twice: it carried on from the last good piece.
    const before = s.asked.filter((o) => o < cutAt);
    expect(new Set(before).size).toBe(before.length);
    expect(s.asked.filter((o) => o === cutAt)).toHaveLength(1);
    expect(statuses.has('waiting')).toBe(true);
  });

  it('closing and reopening the app resumes a partial transfer from where it stopped', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 6 * MB);
    const sha = await sha256OfFile(file);
    const s = sender(file);
    const spec = {
      peer: PEER,
      peerName: 'Mia',
      name: 'build.zip',
      size: 6 * MB,
      sha256: sha,
      source: source(),
      dir: t.mine,
      chunk: CHUNK,
      window: 1,
    };
    const first = t.reg;
    let pieces = 0;
    const quit = first.receive({
      ...spec,
      fetch: async (offset) => {
        // Beluga quits after 10 pieces.
        if (++pieces === 10) first.stop();
        return s.fetch(offset);
      },
    });
    await expect(quit).rejects.toThrow();
    const journal = (await first.partials.list())[0]!;
    expect(journal.received).toBeGreaterThan(0);
    expect(journal.received).toBeLessThan(6 * MB);
    // The next start: a new registry over the same folder carries on.
    const second = t.make();
    const resumed = sender(file);
    const got = await second.receive({ ...spec, fetch: resumed.fetch });
    expect(resumed.asked[0]).toBe(journal.received);
    expect(await sha256OfFile(got)).toBe(sha);
  });

  it('cleans up a partial transfer nobody resumed within a day', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 2 * MB);
    const s = sender(file);
    let n = 0;
    await expect(
      t.reg.receive({
        peer: PEER,
        peerName: 'Mia',
        name: 'old.zip',
        size: 2 * MB,
        source: source(),
        dir: t.mine,
        chunk: CHUNK,
        window: 1,
        fetch: async (o) => (++n === 3 && t.reg.stop(), s.fetch(o)),
      }),
    ).rejects.toThrow();
    const [j] = await t.reg.partials.list();
    expect(existsSync(j!.part)).toBe(true);
    // A day and a bit later.
    const later = new TransferRegistry({
      store: t.store,
      dir: path.join(t.root, 'transfers'),
      askUser: async () => 'no',
      now: () => Date.now() + 25 * 60 * 60_000,
    });
    expect(await later.partials.sweep()).toEqual([]);
    expect(existsSync(j!.part)).toBe(false);
    expect(await later.partials.list()).toEqual([]);
  });
});

describe('cancel from each side (BLG-1294)', () => {
  async function midway(t: ReturnType<typeof setup>, cancel: (id: string) => void) {
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 4 * MB);
    const s = sender(file);
    const told: string[] = [];
    const id = t.reg.reserve({
      peer: PEER,
      peerName: 'Mia',
      name: 'build.zip',
      size: 4 * MB,
      key: 'gw:t_abcdefghijk:ref-0000001',
    });
    let n = 0;
    const run = t.reg.receive({
      id,
      peer: PEER,
      peerName: 'Mia',
      name: 'build.zip',
      size: 4 * MB,
      source: source(),
      dir: t.mine,
      chunk: CHUNK,
      window: 1,
      tellOther: (why) => void told.push(why),
      fetch: async (o) => {
        if (++n === 5) cancel(id);
        return s.fetch(o);
      },
    });
    const err = await run.catch((e: unknown) => e);
    return { err, told, id };
  }

  it('the receiver cancels: the partial file goes, and the sender is told', async () => {
    const t = setup();
    const { err, told, id } = await midway(t, (id) => t.reg.cancel(id, 'you'));
    expect(err).toBeInstanceOf(TransferCancelled);
    expect(told).toEqual(['cancelled']);
    expect(readdirSync(t.mine)).toEqual([]);
    expect(await t.reg.wait(id, 10)).toMatchObject({ state: 'cancelled' });
  });

  it('the agent cancels on the transfer id: the same', async () => {
    const t = setup();
    const { err, told, id } = await midway(t, (id) => t.reg.cancel(id, 'agent'));
    expect(err).toBeInstanceOf(TransferCancelled);
    expect(told).toEqual(['cancelled']);
    expect(readdirSync(t.mine)).toEqual([]);
    expect(t.reg.describe(id)).toContain('cancelled');
  });

  it('the sender cancels: the receiver stops and drops its partial file (and tells nobody back)', async () => {
    const t = setup();
    const { err, told } = await midway(t, () => t.reg.cancelledBy(PEER, 'gw:t_abcdefghijk:ref-0000001', 'in'));
    expect(err).toBeInstanceOf(TransferCancelled);
    expect((err as TransferCancelled).by).toBe('them');
    expect(told).toEqual([]);
    expect(readdirSync(t.mine)).toEqual([]);
    expect(t.store.getState().transfers.at(-1)).toMatchObject({
      status: 'cancelled',
      error: 'They cancelled it',
    });
  });

  it('on the sending side: Cancel stops serving it and tells the receiver; their cancel shows there', async () => {
    const t = setup();
    const calls: string[] = [];
    const out = t.reg.trackOut({
      peer: PEER,
      peerName: 'Mia',
      name: 'build.zip',
      size: 4 * MB,
      key: 'room:out-1:build.zip',
      stop: () => void calls.push('stop'),
      tellOther: () => void calls.push('told'),
    });
    out.served(1 * MB);
    // Shown a moment later at most (updates are throttled, never lost).
    await new Promise((r) => setTimeout(r, 300));
    expect(t.store.getState().transfers.at(-1)).toMatchObject({
      direction: 'out',
      status: 'active',
      received: 1 * MB,
    });
    expect(t.reg.cancel(out.id, 'you')).toBe(true);
    expect(calls).toEqual(['stop', 'told']);
    expect(t.store.getState().transfers.at(-1)).toMatchObject({
      status: 'cancelled',
    });
    const theirs = t.reg.trackOut({
      peer: PEER,
      peerName: 'Mia',
      name: 'two.zip',
      size: 4 * MB,
      key: 'room:out-2:two.zip',
    });
    expect(t.reg.cancelledBy(PEER, 'room:out-2:two.zip', 'out')).toBe(true);
    expect(t.store.getState().transfers.find((x) => x.id === theirs.id)).toMatchObject({ status: 'cancelled', error: 'Mia cancelled it' });
  });

  it('a file the sender can no longer give ends at once, and its partial goes', async () => {
    const t = setup();
    await expect(
      t.reg.receive({
        peer: PEER,
        peerName: 'Mia',
        name: 'gone.zip',
        size: 4 * MB,
        source: source(),
        dir: t.mine,
        chunk: CHUNK,
        fetch: async () => Promise.reject(new FatalTransferError('That file is no longer available')),
      }),
    ).rejects.toThrow('That file is no longer available');
    expect(readdirSync(t.mine)).toEqual([]);
  });
});

describe('asking first (BLG-1294)', () => {
  const admit = (reg: TransferRegistry, size: number, extra: Partial<Parameters<TransferRegistry['admit']>[0]> = {}) =>
    reg.admit({
      path: 'get_file',
      peer: PEER,
      peerName: 'Mia',
      name: 'build.zip',
      size,
      dest: os.tmpdir(),
      ...extra,
    });

  it('under the old limit nothing is asked; over it, one prompt that says what, from whom and where', async () => {
    const t = setup();
    expect(await admit(t.reg, 10 * MB)).toEqual({ ok: true, asked: false });
    expect(t.asked).toHaveLength(0);
    expect(await admit(t.reg, 71 * MB)).toEqual({ ok: true, asked: true });
    expect(t.asked[0]!.title).toBe('Mia wants to send you build.zip (71 MB). Allow?');
    expect(t.asked[0]!.info).toMatchObject({
      tier: 'ask',
      size: 71 * MB,
      peerName: 'Mia',
      files: 1,
    });
  });

  it('Decline returns a clear "declined"', async () => {
    const t = setup('no');
    const got = await admit(t.reg, 71 * MB);
    expect(got).toMatchObject({ ok: false, reason: 'declined' });
    expect(got.ok ? '' : got.message).toMatch(/^Declined/);
  });

  it('Always from this person: the next one up to 2 GB comes without a prompt, a bigger one still asks', async () => {
    const t = setup('always');
    await admit(t.reg, 71 * MB);
    expect(t.asked).toHaveLength(1);
    await admit(t.reg, 1 * GB);
    expect(t.asked).toHaveLength(1);
    await admit(t.reg, 3 * GB);
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1]!.info.tier).toBe('strong');
    // It's kept for the next start.
    expect(await t.make().isAlways(PEER)).toBe(true);
  });

  it('an Always on a big tier is never kept', async () => {
    const t = setup('always');
    await admit(t.reg, 3 * GB);
    expect(await t.reg.isAlways(PEER)).toBe(false);
  });

  it('an explicit ask skips the prompt below 2 GB, not above; over 5 GB the prompt warns twice', async () => {
    const t = setup();
    expect(await admit(t.reg, 1 * GB, { explicitAsk: true })).toEqual({
      ok: true,
      asked: false,
    });
    expect(await admit(t.reg, 6 * GB, { explicitAsk: true })).toEqual({
      ok: true,
      asked: true,
    });
    expect(t.asked[0]!.info.tier).toBe('huge');
  });

  it('too little disk blocks it before anyone is asked: "needs X, Y free"', async () => {
    const t = setup('yes', 40 * MB);
    const got = await admit(t.reg, 71 * MB);
    expect(got).toMatchObject({ ok: false, reason: 'disk' });
    expect(got.ok ? '' : got.message).toMatch(/needs \d+ MB, 40 MB free$/);
    expect(t.asked).toHaveLength(0);
  });
});

describe('the agent waits on a transfer id (BLG-1294)', () => {
  it('wait_for gets where it was saved; one it did not wait for is told in its chat', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 1 * MB, 'r.bin');
    const s = sender(file);
    const id = t.reg.reserve({
      peer: PEER,
      peerName: 'Mia',
      name: 'r.bin',
      size: 1 * MB,
      key: 'k',
      conversation: 'ws:abc',
    });
    expect(t.reg.describe(id)).toContain('waits for your user');
    const run = t.reg.receive({
      id,
      peer: PEER,
      peerName: 'Mia',
      name: 'r.bin',
      size: 1 * MB,
      source: source(),
      dir: t.mine,
      chunk: CHUNK,
      conversation: 'ws:abc',
      fetch: s.fetch,
    });
    const saved = await run;
    expect(await t.reg.wait(id, 10)).toEqual({ state: 'done', savedTo: saved });
    expect(t.ended[0]).toContain(`Transfer ${id} is done: saved to ${saved}`);
  });
});

describe('edge cases found in review (BLG-1294)', () => {
  it('a cancel while you are still asked sticks: nothing is pulled after', async () => {
    const t = setup();
    const id = t.reg.reserve({ peer: PEER, peerName: 'Mia', name: 'a.zip', size: 4 * MB, key: 'gw:t_abcdefghijk:ref-0000001' });
    t.reg.cancel(id, 'you');
    let asked = 0;
    const run = t.reg.receive({ id, peer: PEER, peerName: 'Mia', name: 'a.zip', size: 4 * MB, source: source(), dir: t.mine, chunk: CHUNK, fetch: async () => (asked++, { bytes: Buffer.alloc(CHUNK) }) });
    await expect(run).rejects.toBeInstanceOf(TransferCancelled);
    expect(asked).toBe(0);
  });

  it('the sender cancels while you are asked: nothing is pulled after', async () => {
    const t = setup();
    const id = t.reg.reserve({ peer: PEER, peerName: 'Mia', name: 'a.zip', size: 4 * MB, key: 'gw:t_abcdefghijk:ref-0000001' });
    t.reg.cancelledBy(PEER, 'gw:t_abcdefghijk:ref-0000001', 'in');
    let asked = 0;
    await expect(t.reg.receive({ id, peer: PEER, peerName: 'Mia', name: 'a.zip', size: 4 * MB, source: source(), dir: t.mine, chunk: CHUNK, fetch: async () => (asked++, { bytes: Buffer.alloc(CHUNK) }) })).rejects.toBeInstanceOf(TransferCancelled);
    expect(asked).toBe(0);
  });

  it('the same file pulled twice at once is one transfer on one partial file', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 2 * MB);
    const sha = await sha256OfFile(file);
    const s = sender(file);
    const spec = { peer: PEER, peerName: 'Mia', name: 'build.zip', size: 2 * MB, sha256: sha, source: source(), dir: t.mine, chunk: CHUNK, fetch: s.fetch };
    const [a, b] = await Promise.all([t.reg.receive(spec), t.reg.receive(spec)]);
    expect(a).toBe(b);
    expect(readdirSync(t.mine)).toEqual(['build.zip']);
    expect(new Set(s.asked).size).toBe(s.asked.length);
  });

  it('a crash just after the rename does not fetch the file again', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 1 * MB);
    const sha = await sha256OfFile(file);
    const s = sender(file);
    const landed = await t.reg.receive({ peer: PEER, peerName: 'Mia', name: 'build.zip', size: 1 * MB, sha256: sha, source: source(), dir: t.mine, chunk: CHUNK, fetch: s.fetch });
    // As if Beluga died between the rename and the journal's removal.
    await t.reg.partials.save({ id: 'x_crashedjournal', peer: PEER, peerName: 'Mia', source: source(), name: 'build.zip', size: 1 * MB, sha256: sha, dir: t.mine, part: path.join(t.mine, '.gone.beluga-part'), received: 1 * MB, landedAt: landed, createdAt: Date.now(), updatedAt: Date.now() });
    const again = sender(file);
    const got = await t.make().receive({ peer: PEER, peerName: 'Mia', name: 'build.zip', size: 1 * MB, sha256: sha, source: source(), dir: t.mine, chunk: CHUNK, fetch: again.fetch });
    expect(got).toBe(landed);
    expect(again.asked).toEqual([]);
    expect(readdirSync(t.mine)).toEqual(['build.zip']);
  });

  it('a partial file is only carried on to the same folder, and only when a checksum can prove it whole', async () => {
    const t = setup();
    await fs.mkdir(t.theirs, { recursive: true });
    const file = bigFile(t.theirs, 2 * MB);
    const sha = await sha256OfFile(file);
    const s = sender(file);
    let n = 0;
    await expect(t.reg.receive({ peer: PEER, peerName: 'Mia', name: 'b.zip', size: 2 * MB, sha256: sha, source: source(), dir: t.mine, chunk: CHUNK, window: 1, fetch: async (o) => (++n === 3 && t.reg.stop(), s.fetch(o)) })).rejects.toThrow();
    // Asked again into another folder: it starts over there, and the old partial goes.
    const elsewhere = path.join(t.root, 'elsewhere');
    const fresh = sender(file);
    const got = await t.make().receive({ peer: PEER, peerName: 'Mia', name: 'b.zip', size: 2 * MB, sha256: sha, source: source(), dir: elsewhere, chunk: CHUNK, fetch: fresh.fetch });
    expect(path.dirname(got)).toBe(elsewhere);
    expect(fresh.asked[0]).toBe(0);
    expect(readdirSync(t.mine)).toEqual([]);
  });
});

