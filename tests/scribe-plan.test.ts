import { describe, expect, it } from 'vitest';

describe('what Macs tell each other about writing down (BLG-718)', () => {
  it('statuses, phrase parts and words back are checked as they arrive', async () => {
    const { parseStage, CLIP_PART } = await import('../src/shared/calls.js');
    expect(parseStage('{"k":"scribe","by":"a","ready":true,"backlog":4,"speed":5.5,"cpu":0.3}')).toEqual({ k: 'scribe', by: 'a', ready: true, backlog: 4, speed: 5.5, cpu: 0.3 });
    expect(parseStage('{"k":"clip","by":"a","id":"p1","part":0,"parts":2,"seconds":6,"b64":"UklGRg=="}')).toMatchObject({ k: 'clip', parts: 2 });
    // Not base64, too big, or out of range: dropped.
    expect(parseStage('{"k":"clip","by":"a","id":"p1","part":0,"parts":2,"seconds":6,"b64":"<script>"}')).toBeUndefined();
    expect(parseStage(JSON.stringify({ k: 'clip', by: 'a', id: 'p1', part: 0, parts: 1, seconds: 6, b64: 'A'.repeat(CLIP_PART + 4) }))).toBeUndefined();
    expect(parseStage('{"k":"clip","by":"a","id":"p1","part":3,"parts":2,"seconds":6,"b64":"AA=="}')).toBeUndefined();
    expect(parseStage('{"k":"clip-text","by":"a","id":"p1","text":"ship it"}')).toEqual({ k: 'clip-text', by: 'a', id: 'p1', text: 'ship it' });
  });
});
