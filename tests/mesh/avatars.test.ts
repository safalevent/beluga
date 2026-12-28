import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AvatarBook } from '../../src/net/mesh/avatars.js';
import { type Crowd, crowd } from './helpers.js';

/** A tiny PNG-looking picture (the signature is all the store checks), different per `seed`. */
const png = (seed: string): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(seed)]);
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const peer = (c: string): string => c.repeat(32);

describe('the avatar book', () => {
  it("takes someone's picture only if it's the one they announced and it checks out", () => {
    const book = new AvatarBook(mkdtempSync(path.join(tmpdir(), 'avatars-')));
    const pic = png('theirs');
    expect(book.receive(peer('a'), sha(pic), pic)).toBe(false);
    book.announce(peer('a'), sha(pic));
    expect(book.receive(peer('a'), sha(pic), png('other'))).toBe(false);
    expect(book.receive(peer('b'), sha(pic), pic)).toBe(false);
    expect(book.receive(peer('a'), sha(pic), pic)).toBe(true);
    expect(book.has(sha(pic))).toBe(true);
    book.announce(peer('a'), undefined);
    expect(book.has(sha(pic))).toBe(false);
  });
});

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});
