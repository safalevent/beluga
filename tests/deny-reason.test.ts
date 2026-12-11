import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BELUGA_FOLDER_REASON, DENY_REASON, OUTSIDE_REASON, decideTool, denyReason, secretCommandReason } from '../src/agent/policy.js';
import { belugaHome } from '../src/core/home.js';

/** BLG-348: a write refused for being outside the shared folders says so, not "credential files". */
describe('why a write is refused', () => {
  const ctx = { cwd: '/work/chat', roots: ['/work/chat'], autoEdit: true, scope: 'folder' as const };
  const key = ['/Users/me', '.ssh', 'id_rsa'].join('/');

  it('says “outside the shared folders” for a plain file elsewhere', () => {
    const input = { file_path: '/Users/me/Desktop/report.md', content: 'x' };
    expect(decideTool('Write', input, ctx)).toBe('deny');
    expect(denyReason('Write', input, ctx)).toBe(OUTSIDE_REASON);
    expect(OUTSIDE_REASON).toContain('outside the shared folders');
  });

  it('still says credential files for one', () => {
    const input = { file_path: key, content: 'x' };
    expect(decideTool('Write', input, ctx)).toBe('deny');
    expect(denyReason('Write', input, ctx)).toBe(DENY_REASON);
  });

  it('keeps the plain reason for a read of a secret', () => {
    expect(denyReason('Read', { file_path: key }, ctx)).toBe(DENY_REASON);
  });

  it('a write inside the folder is not refused', () => {
    expect(decideTool('Write', { file_path: '/work/chat/notes.md', content: 'x' }, ctx)).toBe('allow');
  });
});

/** A command refused for a secret's name says which name, and never sends your agent to share a folder. */
describe('why a command is refused', () => {
  const friend = { cwd: '/work/chat', roots: ['/work/chat'], autoEdit: false, scope: 'folder' as const };
  const own = { ...friend, scope: 'full' as const, dotenv: true, yourRun: true };

  it('names what it matched, also through quotes', () => {
    for (const [command, name] of [
      ['cat ~/.aws/config', '.aws'],
      ['cat ".a"ws/config', '.aws'],
      ['cat web/.env.local', '.env.local'],
      ["grep -n '.aws' README.md; cat ~/.ssh/config", '.ssh'],
    ] as const) {
      expect(decideTool('Bash', { command }, friend), command).toBe('deny');
      expect(denyReason('Bash', { command }, friend), command).toBe(secretCommandReason(name));
    }
  });

  it("says it for your own run too, when the command names one of Beluga's own files", () => {
    const command = 'cat ~/.beluga/daemon.json';
    expect(decideTool('Bash', { command }, own)).toBe('deny');
    expect(denyReason('Bash', { command }, own)).toBe(secretCommandReason('.beluga/daemon.json'));
  });

  it('says it for a command to run on a friend’s computer, and for a view’s', () => {
    expect(denyReason('mcp__beluga__run_on', { command: 'cat ~/.netrc' }, own)).toBe(secretCommandReason('.netrc'));
    const view = { view: { type: 'table', source: { kind: 'command', command: 'cat ~/.netrc' } } };
    expect(decideTool('mcp__beluga_view__show', view, own)).toBe('deny');
    expect(denyReason('mcp__beluga_view__show', view, own)).toBe(secretCommandReason('.netrc'));
  });

  it('speaks of shared folders only when the folder is the cause', () => {
    for (const reason of [DENY_REASON, secretCommandReason('.aws')]) expect(reason).not.toContain('shared folders');
  });
});

/** Ratel B1: a read of Beluga's own folder (no credential in it) says where it is, not "credential files". */
describe('why a read is refused', () => {
  const ctx = { cwd: '/work/chat', roots: ['/work/chat'], autoEdit: true, scope: 'full' as const };
  const key = ['/Users/me', '.ssh', 'id_rsa'].join('/');

  it("says Beluga's own folder for a file there", () => {
    const input = { file_path: path.join(belugaHome(), 'proof', 'i_x', 'notes.txt') };
    expect(decideTool('Read', input, ctx)).toBe('deny');
    expect(denyReason('Read', input, ctx)).toBe(BELUGA_FOLDER_REASON);
  });

  it('still says credential files for a key, also one kept in that folder', () => {
    expect(denyReason('Read', { file_path: key }, ctx)).toBe(DENY_REASON);
    expect(denyReason('Read', { file_path: path.join(belugaHome(), 'tasks', 'files', 'id_rsa') }, ctx)).toBe(DENY_REASON);
  });
});
