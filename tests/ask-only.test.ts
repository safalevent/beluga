import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ASK_ONLY_REASON, DENY_REASON, decideTool, denyReason } from '../src/agent/policy.js';
import { isReadOnlyCommand } from '../src/agent/read-only.js';
import { carrySession } from '../src/agent/session-carry.js';
import { encodeProjectDir } from '../src/agent/runtime/claude/claude-sessions.js';
import { status } from '../src/workspaces/git.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/** "Never change main": runs in a project's main folder are questions only (see policy.ts). */

const main = { cwd: '/work/app', roots: ['/work/app'], autoEdit: false, askOnly: true, scope: 'full' as const };

describe('isReadOnlyCommand', () => {
  it('lets sed print, and env list names, but nothing that writes or runs', () => {
    for (const c of ["sed -n '12,40p' supabase/migrations/001.sql", "sed -n '/create table/,/;/p' a.sql", 'sed 5q a.sql', "sed -n -e '$p' a", 'env | cut -d= -f1 | sort', 'printenv HOME']) expect(isReadOnlyCommand(c), c).toBe(true);
    for (const c of ["sed -i 's/a/b/' a", "sed 's/a/b/w out' a", "sed -n '1p;w out' a", 'sed -f script a', "sed -n 'e rm -rf x' a", 'env FOO=1 node x.js', 'env rm a']) expect(isReadOnlyCommand(c), c).toBe(false);
  });

  it('lets through commands that only look', () => {
    for (const c of [
      'ls -la',
      'cat README.md | head -20',
      'git status',
      'git log --oneline -20',
      'git diff origin/main --stat',
      'git show HEAD~1:src/a.ts',
      'git branch -a',
      'git branch --list "klaud/*"',
      'git -C ../other status',
      'rg "TODO" src && wc -l src/*.ts',
      'find . -name "*.ts" -not -path "./node_modules/*"',
      'grep -rn requireUser src 2>/dev/null',
      'npm ls react',
      'git remote -v',
      'git config --get remote.origin.url',
      'GIT_PAGER=cat git log -3',
      'cd src && ls',
    ])
      expect(isReadOnlyCommand(c), c).toBe(true);
  });

  it('refuses anything that could change files, git or run other programs', () => {
    for (const c of [
      'git commit -am wip',
      'git push',
      'git merge feature',
      'git reset --hard',
      'git checkout -b x',
      'git branch -D old',
      'git branch new-one',
      'git stash',
      'git tag v1',
      'git config user.name x',
      'git diff --output=patch.diff',
      'rm -rf build',
      'echo hi > notes.txt',
      'cat a >> b',
      'sed -i s/a/b/ file',
      'npm install',
      'npm test',
      'find . -delete',
      'find . -name x -exec rm {} \\;',
      'ls; rm x',
      'ls && touch x',
      'cat $(rm x)',
      'echo `rm x`',
      'sort -o out.txt in.txt',
      'xargs rm',
      'python3 script.py',
      'node -e "require(\'fs\').writeFileSync(\'x\', \'\')"',
      'cat <<EOF > x',
      '',
    ])
      expect(isReadOnlyCommand(c), c).toBe(false);
  });
});

describe('decideTool in a main folder (ask-only)', () => {
  it('denies every edit, even with full trust', () => {
    for (const t of ['Write', 'Edit', 'MultiEdit']) expect(decideTool(t, { file_path: 'src/a.ts' }, main)).toBe('deny');
    expect(decideTool('NotebookEdit', { notebook_path: 'a.ipynb' }, main)).toBe('deny');
    expect(decideTool('Edit', { file_path: 'src/a.ts' }, { ...main, autoEdit: true })).toBe('deny');
  });

  it('denies shell commands that change things, and leaves read-only ones to the usual rules', () => {
    expect(decideTool('Bash', { command: 'git commit -am x' }, main)).toBe('deny');
    expect(decideTool('Bash', { command: 'npm install' }, main)).toBe('deny');
    expect(decideTool('Bash', { command: 'git status' }, main)).toBe('ask');
    expect(decideTool('Bash', { command: 'cat .env' }, main)).toBe('deny');
  });

  it('can still read, and offers work_in_project', () => {
    expect(decideTool('Read', { file_path: 'src/a.ts' }, main)).toBe('allow');
    expect(decideTool('Grep', { pattern: 'TODO' }, main)).toBe('allow');
    expect(decideTool('mcp__beluga__work_in_project', { task: 'x' }, main)).toBe('allow');
  });

  it('keeps fetched files out of the main folder', () => {
    expect(decideTool('mcp__beluga__get_peer_file', { peer: 'bob', path: '~/x', save_to: '/work/app/vendor' }, main)).toBe('deny');
    expect(decideTool('mcp__beluga__get_peer_file', { peer: 'bob', path: '~/x', save_to: '/tmp' }, main)).toBe('ask');
  });

  it('tells Claude why, and what to do instead', () => {
    expect(denyReason('Edit', { file_path: 'a.ts' }, main)).toBe(ASK_ONLY_REASON);
    expect(denyReason('Read', { file_path: '/Users/me/.ssh/id_rsa' }, main)).toBe(DENY_REASON);
    // A view whose command could change something says so, not "credential files".
    const show = { view: { type: 'table', source: { kind: 'command', command: 'npm run report' } } };
    expect(decideTool('mcp__beluga_view__show', show, main)).toBe('deny');
    expect(denyReason('mcp__beluga_view__show', show, main)).toBe(ASK_ONLY_REASON);
    // Outside a main folder nothing changes.
    expect(decideTool('Edit', { file_path: 'src/a.ts' }, { ...main, askOnly: false, autoEdit: true })).toBe('allow');
  });
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

describe('main folders in the workspace list', () => {
  it('marks the main checkout and chats in it as ask-only, never worktrees, and compares main with origin', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-ask-')));
    const repo = path.join(base, 'code', 'app');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '--bare', '-b', 'main', path.join(base, 'app.git')], { stdio: 'pipe' });
    git(repo, 'init', '-b', 'main');
    writeFileSync(path.join(repo, 'a.txt'), '1\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'remote', 'add', 'origin', path.join(base, 'app.git'));
    git(repo, 'push', '-u', 'origin', 'main');
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
    const manager = new WorkspaceManager(store);
    await manager.refresh();
    const project = manager.list.find((p) => p.root)!;
    const chat = await manager.createChat(project.id, 'how does it work?');
    const wt = await manager.createWorktree(project.id, 'feature');
    const standalone = await manager.createStandaloneChat('here', repo);
    const all = manager.list.flatMap((p) => p.workspaces);
    expect(all.find((w) => w.kind === 'main')?.askOnly).toBe(true);
    expect(all.find((w) => w.id === chat.id)?.askOnly).toBe(true);
    expect(all.find((w) => w.id === standalone.id)?.askOnly).toBe(true);
    expect(all.find((w) => w.id === wt.id)?.askOnly).toBeUndefined();
    // Derived, never saved.
    expect(readFileSync(path.join(base, 'home', 'workspaces.json'), 'utf8')).not.toContain('askOnly');

    expect((await status(repo)).upstream).toEqual({ name: 'origin/main', ahead: 0, behind: 0 });
    writeFileSync(path.join(repo, 'a.txt'), '2\n');
    git(repo, 'commit', '-am', 'local');
    expect((await status(repo)).upstream).toEqual({ name: 'origin/main', ahead: 1, behind: 0 });
  });
});

describe('carrySession', () => {
  // Not on Windows: POSIX paths in the fixtures.
  it.skipIf(process.platform === 'win32')('copies a Claude Code conversation next to the folder it continues in', () => {
    const config = mkdtempSync(path.join(os.tmpdir(), 'klaud-cc-'));
    const from = path.join(config, 'projects', encodeProjectDir('/work/app'));
    mkdirSync(from, { recursive: true });
    writeFileSync(path.join(from, 'abc-123.jsonl'), '{"type":"user"}\n');
    expect(carrySession('abc-123', '/work/app', '/work/wt/feature', config)).toBe(true);
    expect(existsSync(path.join(config, 'projects', encodeProjectDir('/work/wt/feature'), 'abc-123.jsonl'))).toBe(true);
    expect(carrySession('missing', '/work/app', '/work/wt/feature', config)).toBe(false);
    expect(carrySession('../evil', '/work/app', '/work/wt/feature', config)).toBe(false);
  });
});

describe('isReadOnlyCommand: what the shell would really run', () => {
  it('splits on separators the way the shell does, escapes included', () => {
    expect(isReadOnlyCommand("ls \\'; rm -rf x; echo \\'")).toBe(false);
    expect(isReadOnlyCommand(String.raw`echo a\;b`)).toBe(true);
  });

  it('refuses environment settings that could run something, or last beyond the command', () => {
    expect(isReadOnlyCommand('PATH=/tmp/evil; git status')).toBe(false);
    expect(isReadOnlyCommand('A=--output=/tmp/x; git diff $A')).toBe(false);
    expect(isReadOnlyCommand('GIT_EXTERNAL_DIFF=/tmp/evil git diff')).toBe(false);
    expect(isReadOnlyCommand('GIT_PAGER=cat git log -3')).toBe(true);
  });
});

describe('a plan’s Claude fixing a conflict in a hidden worktree', () => {
  const fixing = { ...main, roots: ['/work/app', '/k/workspaces/.bases/app/kld-10-base'], fixup: '/k/workspaces/.bases/app/kld-10-base' };

  it('may edit there (and only there); the main folder stays read-only, and git still can’t run', () => {
    expect(decideTool('Edit', { file_path: '/k/workspaces/.bases/app/kld-10-base/src/a.ts' }, fixing)).toBe('allow');
    expect(decideTool('Read', { file_path: '/k/workspaces/.bases/app/kld-10-base/src/a.ts' }, fixing)).toBe('allow');
    expect(decideTool('Edit', { file_path: '/work/app/src/a.ts' }, fixing)).toBe('deny');
    expect(decideTool('Edit', { file_path: '/k/workspaces/.bases/app/kld-11-base/a.ts' }, fixing)).toBe('deny');
    expect(decideTool('Write', { file_path: '/k/workspaces/.bases/app/kld-10-base/.env' }, fixing)).toBe('deny');
    expect(decideTool('Bash', { command: 'git -C /k/workspaces/.bases/app/kld-10-base commit -am x' }, fixing)).toBe('deny');
    expect(decideTool('Edit', { file_path: '/k/workspaces/.bases/app/kld-10-base/src/a.ts' }, main)).toBe('deny');
  });
});

describe('an epic’s worktree working in its sub-tasks’ worktrees in other repos (BLG-561)', () => {
  const epic = { cwd: '/k/workspaces/app/blg-1-pay', roots: ['/k/workspaces/app/blg-1-pay', '/k/workspaces/api/blg-1-pay'], autoEdit: true, scope: 'full' as const, alsoEdit: ['/k/workspaces/api/blg-1-pay'] };

  it('edits there like its own folder, nowhere else; secrets stay refused', () => {
    expect(decideTool('Edit', { file_path: '/k/workspaces/api/blg-1-pay/src/fees.ts' }, epic)).toBe('allow');
    expect(decideTool('Edit', { file_path: '/k/workspaces/app/blg-1-pay/src/fees.ts' }, epic)).toBe('allow');
    expect(decideTool('Edit', { file_path: '/k/workspaces/api/other/src/fees.ts' }, epic)).toBe('ask');
    expect(decideTool('Write', { file_path: '/k/workspaces/api/blg-1-pay/.env' }, epic)).toBe('deny');
    expect(decideTool('Edit', { file_path: '/k/workspaces/api/blg-1-pay/src/fees.ts' }, { ...epic, autoEdit: false })).toBe('ask');
  });
});
