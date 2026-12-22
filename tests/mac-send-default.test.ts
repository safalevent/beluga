import { describe, expect, it } from 'vitest';
import { sendAction } from '../packages/mac/src/chat/send-action.js';

describe('the Mac send action', () => {
  it.each([
    ['queue', false, 'queue'],
    ['queue', true, 'steer'],
    ['steer', false, 'steer'],
    ['steer', true, 'queue'],
  ] as const)('with %s as the default and secondary=%s, it chooses %s', (preferred, secondary, expected) => {
    expect(sendAction(preferred, { busy: true, canSteer: true, secondary })).toBe(expected);
  });

  it.each([
    ['queue', false],
    ['queue', true],
    ['steer', false],
    ['steer', true],
  ] as const)('queues when steering is unavailable with default=%s and secondary=%s', (preferred, secondary) => {
    expect(sendAction(preferred, { busy: true, canSteer: false, secondary })).toBe('queue');
  });
});
