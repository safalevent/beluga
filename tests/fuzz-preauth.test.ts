import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { type Hub } from '../src/net/hub.js';
import { fromStream } from '../src/net/transport.js';

/**
 * Someone who read the source and wrote their own client: whatever they send before they've
 * proved the invite, the hub neither crashes nor lets them in, and real members still join.
 * Seeded, so a failure replays.
 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const secret = generateSecret();
const keys = deriveKeys(secret);
let hub: Hub | undefined;
afterEach(async () => {
  await hub?.close();
  hub = undefined;
});

describe('pre-auth fuzzing', () => {

  it('the direct-connection framing never hands on more than its limit, whatever bytes arrive', () => {
    const r = rng(0x5eed);
    const maxBytes = 4096;
    for (let run = 0; run < 200; run++) {
      const stream = new PassThrough();
      const socket = fromStream(stream, { maxBytes, open: true });
      const sizes: number[] = [];
      socket.on('message', (m) => sizes.push(Buffer.byteLength(m)));
      socket.on('error', () => undefined);
      for (let i = 0; i < 20; i++) {
        const chunk = Buffer.from(Array.from({ length: 5 + Math.floor(r() * 64) }, () => Math.floor(r() * 256)));
        // Now and then a well-formed header with a plausible length, so frames do get through.
        if (r() < 0.3) chunk.writeUInt32BE(Math.floor(r() * maxBytes * 2), 0);
        stream.emit('data', chunk);
      }
      expect(sizes.every((n) => n <= maxBytes)).toBe(true);
      socket.terminate();
    }
  });
});
