import { afterEach, describe, expect, it, vi } from 'vitest';
import { lineDecoder } from '../packages/companion/lib/link/rpc.js';

afterEach(() => void vi.unstubAllGlobals());

describe('the phone link line decoder', () => {
  it('decodes UTF-8 by whole lines, also in Bare (the worklet), which has no TextDecoder', () => {
    const bytes = new TextEncoder().encode('{"t":"你是哪个模型"}\n{"t":"ok"}\n');
    const cut = 7; // inside 你's three bytes
    const run = (utf8?: (b: Uint8Array) => string): string[] => {
      const lines: string[] = [];
      const feed = lineDecoder((l) => lines.push(l), utf8);
      feed(bytes.subarray(0, cut));
      feed(bytes.subarray(cut, cut + 3));
      feed(bytes.subarray(cut + 3));
      return lines.map((l) => JSON.parse(l).t);
    };
    expect(run()).toEqual(['你是哪个模型', 'ok']);
    vi.stubGlobal('TextDecoder', undefined);
    expect(run((b) => Buffer.from(b).toString('utf8'))).toEqual(['你是哪个模型', 'ok']);
  });
});
