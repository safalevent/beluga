import { describe, expect, it } from 'vitest';
import { parseScriptLine, parseSetupFix } from '../src/agent/setup-fixer.js';

describe('parseSetupFix', () => {
  it('reads the last SETUP line', () => {
    expect(parseSetupFix('It has a pnpm lockfile.\nSETUP: pnpm install')).toEqual({ command: 'pnpm install' });
    expect(parseSetupFix('SETUP: npm ci\nOn second thought:\n`SETUP: bun install`')).toEqual({ command: 'bun install' });
  });
});

describe('parseScriptLine', () => {
  it('reads RUN and SETUP lines apart', () => {
    const said = 'It has a Makefile.\nSETUP: make deps\nRUN: `make dev`';
    expect(parseScriptLine(said, 'SETUP')).toEqual({ command: 'make deps' });
    expect(parseScriptLine(said, 'RUN')).toEqual({ command: 'make dev' });
    expect(parseScriptLine('A library.\nRUN: none', 'RUN')).toEqual({ none: true });
    expect(parseScriptLine('SETUP: npm ci', 'RUN')).toBeUndefined();
  });
});
