import { describe, expect, it } from 'vitest';
import { API } from '../src/ipc/api.js';

/** BLG-1190: a call's camera, microphone or screen that didn't open says why, and the daemon log keeps the error. */
describe('a failed camera, microphone or screen request', () => {
  const args = API['diagnostics.windowMedia'].args;

  it('takes only a short, known shape', () => {
    expect(args.safeParse([{ kind: 'camera', name: 'NotFoundError', message: '', ms: 3 }]).success).toBe(true);
    expect(args.safeParse([{ kind: 'speaker', name: 'NotFoundError', message: '', ms: 3 }]).success).toBe(false);
    expect(args.safeParse([{ kind: 'camera', name: '', message: '', ms: 3 }]).success).toBe(false);
    expect(args.safeParse([{ kind: 'camera', name: 'x', message: '', ms: 3, extra: 1 }]).success).toBe(false);
  });
});
