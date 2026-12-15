import { describe, expect, it } from 'vitest';
import { MEDIA_MESSAGE_MAX, mediaFailure, retryAnyCamera } from '../packages/mac/src/call/media-errors.js';
import { API } from '../src/ipc/api.js';

/** BLG-1190: a call's camera, microphone or screen that didn't open says why, and the daemon log keeps the error. */
describe('a failed camera, microphone or screen request', () => {
  const args = API['diagnostics.windowMedia'].args;

  it('keeps the error name and message of a DOMException-like error', () => {
    const err = Object.assign(new Error('Could not start video source'), { name: 'NotReadableError' });
    expect(mediaFailure('camera', err, 12.4)).toEqual({ kind: 'camera', name: 'NotReadableError', message: 'Could not start video source', ms: 12 });
  });

  it('reads plain objects and anything thrown, and fits what the daemon takes', () => {
    expect(mediaFailure('screen', { name: 'NotAllowedError', message: 'Permission denied' }, 5)).toMatchObject({ name: 'NotAllowedError', message: 'Permission denied' });
    expect(mediaFailure('microphone', 'boom', -3)).toEqual({ kind: 'microphone', name: 'Error', message: 'boom', ms: 0 });
    const long = mediaFailure('camera', new Error('x'.repeat(2_000)), 1e12);
    expect(long.message).toHaveLength(MEDIA_MESSAGE_MAX);
    expect(args.safeParse([long]).success).toBe(true);
    expect(args.safeParse([mediaFailure('screen', undefined, 1)]).success).toBe(true);
  });

  it('takes only a short, known shape', () => {
    expect(args.safeParse([{ kind: 'camera', name: 'NotFoundError', message: '', ms: 3 }]).success).toBe(true);
    expect(args.safeParse([{ kind: 'speaker', name: 'NotFoundError', message: '', ms: 3 }]).success).toBe(false);
    expect(args.safeParse([{ kind: 'camera', name: '', message: '', ms: 3 }]).success).toBe(false);
    expect(args.safeParse([{ kind: 'camera', name: 'x', message: '', ms: 3, extra: 1 }]).success).toBe(false);
  });

  it('asks again for any camera only when the size asked for was too much', () => {
    expect(retryAnyCamera('OverconstrainedError')).toBe(true);
    expect(retryAnyCamera('NotAllowedError')).toBe(false);
    expect(retryAnyCamera('NotReadableError')).toBe(false);
  });
});
