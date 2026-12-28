import { afterEach, describe, expect, it } from 'vitest';
import { decideTool } from '../../src/agent/policy.js';
import { type Crowd } from '../mesh/helpers.js';
import { type Mac } from './helpers.js';

/** "Message @theo about…": your Claude sends Theo a direct message, not a line in a room Theo isn't in. */

let net: Crowd | undefined;
const macs: Mac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

describe('message_person', () => {
  it('runs in your own run, and asks in anyone else’s', () => {
    const ctx = { cwd: '/w', roots: ['/w'], autoEdit: false, scope: 'folder' } as const;
    expect(decideTool('mcp__beluga__message_person', { person: 'theo', text: 'hi' }, { ...ctx, yourRun: true })).toBe('allow');
    expect(decideTool('mcp__beluga__message_person', { person: 'theo', text: 'hi' }, ctx)).toBe('ask');
  });
});
