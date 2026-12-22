import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { listSkills } from '../src/core/claude-code/skills.js';
import type { Session } from '../src/core/session.js';
import { API } from '../src/ipc/api.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { suggest } from '../src/ui/suggest.js';

const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** Claude's skills and custom commands for the / list (BLG-217). */
describe('listSkills', () => {
  it('lists project skills and custom commands before a new chat exists', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'skills-draft-'));
    const cwd = path.join(root, 'repo');
    write(path.join(cwd, '.claude/skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: Deploy the app\n---\nDeploy.');
    write(path.join(cwd, '.claude/commands/sync.md'), 'Sync the branch');
    vi.stubEnv('BELUGA_CLAUDE_HOME', path.join(root, 'home'));
    try {
      const args = API['claudeCode.skills'].args.parse(['draft', cwd]);
      const session = { workspaces: { inChannel: () => undefined } } as unknown as Session;
      const skills = await HANDLERS['claudeCode.skills'](session, ...args);
      expect(skills).toEqual([
        { name: 'deploy', description: 'Deploy the app', kind: 'skill', source: 'project' },
        { name: 'sync', description: 'Sync the branch', kind: 'command', source: 'project' },
      ]);
      expect(suggest('/dep', { peers: [], selfId: 'me', skills })).toEqual([
        { label: '/deploy', value: '/deploy ', hint: 'Deploy the app', enter: 'complete', kind: 'skill' },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads the project's, yours and your enabled plugins' skills and commands", async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'skills-'));
    const home = path.join(root, 'home');
    const cwd = path.join(root, 'repo');
    write(path.join(cwd, '.claude/skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: "Ship it to staging"\n---\nBody');
    write(path.join(home, 'skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: mine\n---\n');
    write(path.join(home, 'commands/fix.md'), '---\nargument-hint: [issue]\n---\n# Fix an issue\nSteps');
    write(path.join(home, 'commands/git/sync.md'), 'Sync with origin');
    const plugin = path.join(root, 'plugin');
    write(path.join(plugin, 'skills/migrate/SKILL.md'), '---\nname: migrate\ndescription: Run migrations\n---\n');
    write(path.join(root, 'off/skills/nope/SKILL.md'), '---\nname: nope\n---\n');
    write(path.join(home, 'plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'supabase@mkt': [{ installPath: plugin }], 'off@mkt': [{ installPath: path.join(root, 'off') }] } }));
    write(path.join(home, 'settings.json'), JSON.stringify({ enabledPlugins: { 'supabase@mkt': true, 'off@mkt': false } }));
    const skills = await listSkills(cwd, home);
    expect(skills).toEqual([
      { name: 'deploy', description: 'Ship it to staging', kind: 'skill', source: 'project' },
      { name: 'fix', description: 'Fix an issue', kind: 'command', source: 'user', args: '[issue]' },
      { name: 'sync', description: 'Sync with origin', kind: 'command', source: 'user' },
      { name: 'supabase:migrate', description: 'Run migrations', kind: 'skill', source: 'plugin' },
    ]);
  });
});

