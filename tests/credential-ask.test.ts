import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { credentialFileOf, decideTool } from '../src/agent/policy.js';
import { belugaHome } from '../src/core/home.js';

const own = { cwd: '/work/proj', roots: ['/work/proj'], autoEdit: true, scope: 'full' as const, dotenv: true, yourRun: true };
const friend = { cwd: '/work/proj', roots: ['/work/proj'], autoEdit: true, scope: 'folder' as const };
const key = '/Users/me/.ssh/id_ed25519';
const cloud = '/Users/me/.aws/credentials';

describe('your own agent on one credential file', () => {
  it('asks you (Allow once) for a read or an edit of a key, a cloud login or a token file', () => {
    for (const [tool, input] of [
      ['Read', { file_path: key }],
      ['Read', { file_path: cloud }],
      ['Read', { file_path: '/Users/me/.npmrc' }],
      ['Read', { file_path: 'certs/server.pem' }],
      ['Edit', { file_path: cloud }],
      ['Write', { file_path: '/Users/me/.npmrc' }],
    ] as const) {
      expect(decideTool(tool, input, own), `${tool} ${JSON.stringify(input)}`).toBe('secret');
      expect(credentialFileOf(tool, input, own)).toBeTruthy();
    }
  });

  it("never asks for Beluga's own files, a folder search, a friend's run, or an edit from a main folder", () => {
    const daemon = path.join(belugaHome(), 'daemon.json');
    expect(decideTool('Read', { file_path: daemon }, own)).toBe('deny');
    expect(credentialFileOf('Read', { file_path: daemon }, own)).toBeUndefined();
    expect(decideTool('Glob', { pattern: '**/*.pem' }, own)).toBe('deny');
    expect(decideTool('Read', { file_path: key }, friend)).toBe('deny');
    expect(decideTool('Edit', { file_path: cloud }, { ...own, askOnly: true })).toBe('deny');
    expect(decideTool('Read', { file_path: key }, { ...own, askOnly: true })).toBe('secret');
  });

  it('leaves a .env file to its own ask, and ordinary files alone', () => {
    expect(credentialFileOf('Read', { file_path: '.env' }, own)).toBeUndefined();
    expect(decideTool('Read', { file_path: '.env' }, own)).toBe('secret');
    expect(credentialFileOf('Read', { file_path: 'src/a.ts' }, own)).toBeUndefined();
    // A key a friend sent you keeps its own ask (gateway secrets).
    expect(credentialFileOf('Read', { file_path: path.join(belugaHome(), 'tasks', 'files', 't1', 'id_ed25519') }, own)).toBeUndefined();
  });
});
