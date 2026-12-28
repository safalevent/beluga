import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultRunsWithOn } from '../src/machines/continue-on-agent.js';
import { decideTool } from '../src/agent/policy.js';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';

/**
 * Work moves to a factory and back (BLG-1536): arriving, it is the mover's (Open, unless they picked
 * Private) and runs as theirs in the queue; only its owner or an admin moves it away; its changes not
 * committed and its conversation go each way.
 */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const { you, theo, mia } = DEMO_FACTORY_PEOPLE;

describe('continue_on: the agent moves its chat', () => {
  it('only your own run may move your work, and a factory gets your default Runs With', () => {
    const ctx = { roots: [], cwd: '/tmp', scope: 'full' } as unknown as Parameters<typeof decideTool>[2];
    expect(decideTool('mcp__beluga__continue_on', { computer: 'build-box' }, { ...ctx, yourRun: true })).toBe('allow');
    expect(decideTool('mcp__beluga__continue_on', { computer: 'build-box' }, { ...ctx, yourRun: false })).toBe('deny');
    expect(defaultRunsWithOn(demoFactory(0))).toEqual({ kind: 'mine', agent: 'claude' });
    expect(defaultRunsWithOn({ ...demoFactory(0), you: { ...demoFactory(0).you, signIns: [] } })).toEqual({ kind: 'factory', id: 'runner-claude' });
  });
});
