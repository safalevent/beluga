import { describe, expect, it } from 'vitest';
import { blanksIn, cloneOf, readsPrivate } from '../src/core/sentinel/clone.js';
import { readDef } from '../src/core/sentinel/whale-def.js';

/** A whale given away carries nothing of the giver's that they didn't leave in (BLG-1885). */

const def = readDef({
  name: 'Kay’s morning mail',
  icon: 'eye',
  look: { name: 'Mail Bubbles', species: 'narwhal', tint: 'lilac' },
  trigger: { kind: 'schedule', every: 'day', at: '09:00', missed: 'catch-up' },
  steps: [
    { kind: 'script', id: 'a', name: 'Get', command: 'python3 "/Users/kay/.mail/mail.py" fetch --case 059567126757', cwd: 'home', timeoutSec: 60 },
    { kind: 'claude', id: 'b', name: 'Read', prompt: 'Kay reads kay.o+x@gmail.com. Okay? Write to noreply@github.com never.', where: 'mac' },
    { kind: 'message', id: 'c', name: 'Tell Theo', to: 'dm:theo', text: 'hi' },
  ],
  access: 'look',
  limits: { minutes: 30, pauseAfter: 3 },
  paused: false,
});

describe('a whale of their own', () => {
  it('goes without what is the giver’s, says what it took out, and starts asleep', () => {
    const c = cloneOf(def, ['Kay Ozan']);
    const text = JSON.stringify(c.def);
    expect(text).not.toMatch(/\bkay\b|gmail|059567126757|theo/i);
    // Part of another word is no name, and a sender nobody reads is nobody's.
    expect(text).toContain('Okay? Write to noreply@github.com');
    expect(text).toContain('$HOME/.mail/mail.py');
    expect(c.personal.map((p) => p.kind)).toEqual(['email', 'home', 'name', 'number']);
    expect(c).toMatchObject({ files: ['mail.py'], without: ['Tell Theo'], def: { paused: true } });
    expect(blanksIn(c.def)).toEqual(['your name', 'your number', 'your email address']);
    expect(readsPrivate(def)).toBe(true);
  });

  it('leaves in what the giver says stays', () => {
    const c = cloneOf(def, ['Kay'], ['059567126757']);
    expect(JSON.stringify(c.def)).toContain('059567126757');
    expect(JSON.stringify(c.def)).not.toContain('gmail');
  });
});
