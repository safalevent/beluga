import { describe, expect, it } from 'vitest';
import { answeringIn, otherKeySteers, sendAction, sendsUrgent } from '../packages/mac/src/chat/send-action.js';

describe('the Mac send action', () => {
  it('steers the running turn when steer is the default', () => {
    expect(sendAction('steer', { busy: true, canSteer: true })).toBe('steer');
  });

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

  it.each([
    ['queue', false],
    ['queue', true],
    ['steer', false],
    ['steer', true],
  ] as const)('sends normally outside a turn with default=%s and secondary=%s', (preferred, secondary) => {
    expect(sendAction(preferred, { busy: false, canSteer: true, secondary })).toBe('send');
    expect(sendAction(preferred, { busy: false, canSteer: false, secondary })).toBe('send');
  });

  it.each([
    ['queue', false, false],
    ['queue', true, true],
    ['steer', false, true],
    ['steer', true, false],
  ] as const)('during a turn with default=%s and secondary=%s, it goes first in line: %s', (preferred, secondary, expected) => {
    expect(sendsUrgent(preferred, { busy: true, canSteer: true, secondary })).toBe(expected);
    expect(sendsUrgent(preferred, { busy: true, canSteer: false, secondary })).toBe(false);
  });

  it('keeps ⌥↩ first in line outside a turn when Queue is the default, as before the preference', () => {
    expect(sendsUrgent('queue', { busy: false, canSteer: true, secondary: true })).toBe(true);
    expect(sendsUrgent('queue', { busy: false, canSteer: false, secondary: true })).toBe(true);
    expect(sendsUrgent('queue', { busy: false, canSteer: true })).toBe(false);
    expect(sendsUrgent('steer', { busy: false, canSteer: true })).toBe(false);
    expect(sendsUrgent('steer', { busy: false, canSteer: true, secondary: true })).toBe(false);
  });

  it('shows ⌥↩ as a steer key only where it steers', () => {
    expect(otherKeySteers('queue', true)).toBe(true);
    expect(otherKeySteers('steer', true)).toBe(false);
    expect(otherKeySteers('queue', false)).toBe(false);
  });
});

describe('the box while a card waits on you', () => {
  const plan = { channel: 'ws:a', question: { kind: 'plan' } };
  const ask = { channel: 'ws:a', question: { kind: 'question' } };

  it('answers the plan or question waiting in this conversation', () => {
    expect(answeringIn([plan], 'ws:a')).toBe('plan');
    expect(answeringIn([ask], 'ws:a')).toBe('question');
  });

  it('is an ordinary box when nothing waits here', () => {
    expect(answeringIn([], 'ws:a')).toBeUndefined();
    expect(answeringIn([plan], 'ws:b')).toBeUndefined();
  });
});
