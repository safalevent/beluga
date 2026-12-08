import { describe, expect, it } from 'vitest';
import { decideTool, mentionsSecret } from '../src/agent/policy.js';

/**
 * Ratel B2: a search whose pattern only names a secret-looking file reads nothing secret; the files
 * it searches still count. Real secret files stay refused.
 */
describe('a search that names a secret only in its pattern', () => {
  const ctx = { cwd: '/work/proj', roots: ['/work/proj'], autoEdit: true, scope: 'full' as const };

  it('is not refused', () => {
    for (const command of [
      'git grep -n "npmrc" -- src',
      'git grep -n "\\.npmrc" src',
      "rg '\\.npmrc|id_rsa' src/",
      'rg -n -i -- .aws docs',
      'grep -rn ".env.local" src | head -20',
      'grep -e .netrc -e credentials.json -r src',
      'rg --regexp=.npmrc src',
    ]) {
      expect(mentionsSecret(command), command).toBe(false);
      expect(decideTool('Bash', { command }, ctx), command).toBe('ask');
    }
  });

  it('still is when a file it reads, or anything else in the command, is a secret', () => {
    for (const command of [
      'grep token .npmrc',
      'grep -e x .npmrc',
      'grep .npmrc -e x', // GNU grep moves options first: .npmrc is a file here
      'grep -f .npmrc src',
      'rg --file .npmrc src',
      'rg -g .npmrc token',
      'grep -A .npmrc x',
      'grep -rn x --include=.npmrc .',
      'grep -Z .npmrc x', // an option it doesn't know: judged as before
      'cat .npmrc | grep x',
      'grep npmrc src; cat .npmrc',
      'grep x $(cat .npmrc)',
      'grep x < .npmrc',
      'xargs grep .npmrc',
      'git -C . grep .npmrc',
      'git grep -- .npmrc',
    ]) {
      expect(mentionsSecret(command), command).toBe(true);
      expect(decideTool('Bash', { command }, ctx), command).toBe('deny');
    }
  });

  it('a project .env template is just a file', () => {
    expect(decideTool('Bash', { command: 'cat .env.example apps/web/.env.sample .env.template' }, ctx)).toBe('ask');
    expect(decideTool('Bash', { command: 'cat apps/web/.env.local' }, ctx)).toBe('deny');
  });
});
