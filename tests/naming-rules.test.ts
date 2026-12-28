import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { setProjectNaming } from '../src/core/naming-rules.js';
import { NamingRules, namingFor, patchRules, TaskNameRule } from '../src/shared/naming.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/** Branch and pull request naming rules, globally and per project (BLG-1033). */

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-naming-'));
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

describe('namingFor', () => {
  const project = (naming?: NamingRules) => ({ name: 'app', ...(naming ? { scripts: { naming } } : {}) });

  it('takes yours for the project, then beluga.json, then Settings, then the built-in', () => {
    const prefs = { branchPrefix: 'kayra/', prTitleRule: 'Imperative, under 70 characters', projectNaming: { app: { branchPrefix: 'me/' } } };
    expect(namingFor(prefs, project({ branchPrefix: 'feat/', prTitle: '[APP] summary' }))).toEqual({ branchPrefix: { value: 'me/', source: 'yours' }, prTitle: { value: '[APP] summary', source: 'team' } });
    expect(namingFor({ ...prefs, projectNaming: {} }, project({ branchPrefix: 'feat/' })).branchPrefix).toEqual({ value: 'feat/', source: 'team' });
    expect(namingFor(prefs, { name: 'other' })).toEqual({ branchPrefix: { value: 'kayra/', source: 'settings' }, prTitle: { value: 'Imperative, under 70 characters', source: 'settings' } });
    expect(namingFor({})).toEqual({ branchPrefix: { value: 'beluga/', source: 'default' } });
  });

  it('keeps an empty prefix as "no prefix", but an empty title rule is no rule', () => {
    expect(namingFor({ branchPrefix: 'kayra/', projectNaming: { app: { branchPrefix: '' } } }, project()).branchPrefix.value).toBe('');
    expect(namingFor({ prTitleRule: '   ' }, project()).prTitle).toBeUndefined();
  });
});

describe('task worktree names', () => {
  it('needs {key} or {title}; a bad one in beluga.json drops alone', () => {
    expect(TaskNameRule.safeParse('fix').success).toBe(false);
    expect(TaskNameRule.safeParse('scm {key}').success).toBe(true);
    expect(NamingRules.parse({ branchPrefix: 'me/', taskName: 'fix' })).toEqual({ branchPrefix: 'me/' });
    expect(patchRules({ taskName: '{key}' }, { taskName: null })).toBeUndefined();
  });
});

describe('beluga.json naming', () => {
  it('saving for the team writes the file and drops your own rules for the project', () => {
    const root = tmp();
    writeFileSync(path.join(root, 'beluga.json'), JSON.stringify({ scripts: { run: 'npm run dev' } }));
    let yours: Record<string, NamingRules> = { app: { prTitle: 'mine' }, other: { branchPrefix: 'o/' } };
    const deps = () => ({ project: { name: 'app', root }, yours, setYours: (all: Readonly<Record<string, NamingRules>>) => void (yours = { ...all }) });
    expect(setProjectNaming(deps(), { branchPrefix: 'feat/' }, true)).toBe('beluga.json');
    expect(JSON.parse(readFileSync(path.join(root, 'beluga.json'), 'utf8'))).toEqual({ scripts: { run: 'npm run dev' }, naming: { branchPrefix: 'feat/', prTitle: 'mine' } });
    expect(yours).toEqual({ other: { branchPrefix: 'o/' } });
    expect(setProjectNaming(deps(), { prTitle: 'just me' })).toBe('yours');
    expect(yours.app).toEqual({ prTitle: 'just me' });
    setProjectNaming(deps(), { prTitle: null });
    expect(yours.app).toBeUndefined();
  });
});

describe('a project of its own prefix', () => {
  it('names new worktree branches in that project only', async () => {
    const base = tmp();
    const code = path.join(base, 'code');
    for (const name of ['app', 'site']) {
      const root = path.join(code, name);
      mkdirSync(root, { recursive: true });
      sh(root, 'init', '-q', '-b', 'main');
      sh(root, 'config', 'user.email', 't@t');
      sh(root, 'config', 'user.name', 'Tess');
      writeFileSync(path.join(root, 'a.txt'), 'a\n');
      sh(root, 'add', '.');
      sh(root, 'commit', '-qm', 'init');
    }
    writeFileSync(path.join(code, 'app', 'beluga.json'), JSON.stringify({ naming: { branchPrefix: 'feat/' } }));
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [code], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    mgr.branchPrefix = (root) => namingFor({ branchPrefix: 'kayra/' }, mgr.list.find((p) => p.root === root)).branchPrefix.value;
    const app = mgr.list.find((p) => p.name === 'app')!;
    const site = mgr.list.find((p) => p.name === 'site')!;
    expect((await mgr.createWorktree(app.id, 'Fix login')).branch).toBe('feat/fix-login');
    expect((await mgr.createWorktree(site.id, 'Fix login')).branch).toBe('kayra/fix-login');
  });
});

