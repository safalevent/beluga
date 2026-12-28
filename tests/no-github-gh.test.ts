import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every program pr.ts would start is written down, and none runs (each fails as if missing).
const ran = vi.hoisted(() => [] as string[][]);
// What the engine starts on Windows goes through another thread, where this mock isn't.
vi.mock('../src/core/proc.js', () => import('node:child_process'));
vi.mock('node:child_process', async (real) => ({
  ...(await real<typeof import('node:child_process')>()),
  execFile: (cmd: string, args: readonly string[], _opts: unknown, done: (err: Error) => void) => {
    ran.push([cmd, ...args]);
    queueMicrotask(() => done(Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' })));
    return {};
  },
}));

const { findPr, forgetGh, listPrs } = await import('../src/workspaces/pr.js');
const { defaultListPrs } = await import('../src/core/stats/counter.js');
const { planGitOf } = await import('../src/core/plans/plan-git.js');
const { onGitHub } = await import('../src/core/branch-state.js');

let base: string;
const before = process.env.BELUGA_GH;

/** A checkout whose origin is `url` (none: no remote at all), as its git config says. */
function repo(name: string, url?: string): string {
  const dir = path.join(base, name);
  mkdirSync(path.join(dir, '.git'), { recursive: true });
  writeFileSync(path.join(dir, '.git', 'config'), url ? `[remote "origin"]\n\turl = ${url}\n` : '[core]\n\tbare = false\n');
  return dir;
}

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'no-github-'));
  process.env.BELUGA_GH = path.join(base, 'gh-stand-in');
  ran.length = 0;
  forgetGh();
});

afterEach(() => {
  if (before === undefined) delete process.env.BELUGA_GH;
  else process.env.BELUGA_GH = before;
  rmSync(base, { recursive: true, force: true });
});

const ghRuns = (): string[][] => ran.filter(([cmd]) => cmd === process.env.BELUGA_GH);

describe('gh is never asked about a project that is not on GitHub', () => {
  const notOnGitHub = [
    ['no remote (a Plastic project’s git beside it)', undefined],
    ['a remote elsewhere', 'https://gitlab.example.com/kay/app.git'],
    ['a remote on this computer', '/srv/git/app.git'],
  ] as const;

  for (const [what, url] of notOnGitHub) {
    it(`${what}: PR polling, the Done sweep, plans and Usage skip gh`, async () => {
      const dir = repo('app', url);
      // Workbench pollPrs/refreshPrs, BoardWork.sweepShipped and the plan pilot all ask through findPr; refreshPrs through listPrs too.
      expect(await findPr(dir, 'beluga/x')).toBeUndefined();
      expect(await listPrs(dir)).toEqual({ prs: new Map(), full: false });
      // Usage's pull request counts.
      expect(JSON.parse(await defaultListPrs(dir, 10))).toEqual([]);
      expect(ghRuns()).toEqual([]);
    });
  }

  it('a GitHub origin still asks gh (the stand-in here: missing, so nothing is found)', async () => {
    const dir = repo('app', 'git@github.com:kay/app.git');
    expect(await findPr(dir, 'beluga/x')).toBeUndefined();
    expect(ghRuns().length).toBeGreaterThan(0);
  });

  it('a plan on a project without GitHub is told to merge into main here, not sent to gh', async () => {
    const dir = repo('app');
    const git = planGitOf({ manager: { repoProject: () => ({ root: dir }), defaultBranchName: async () => 'main' } } as never);
    await expect(git.openPr('p1', 'plan/p', 'P', '')).rejects.toThrow(/isn’t on GitHub: merge the plan into main here/);
    expect(await git.findPr('p1', 'plan/p')).toBeUndefined();
    expect(ghRuns()).toEqual([]);
  });

  it('a project whose origin is elsewhere isn’t offered a PR (the Mac’s Automatic plan step agrees with openPr)', () => {
    const on = (github: boolean | undefined): boolean => onGitHub({ gh: undefined, projects: [{ id: 'p', github, sync: { upstream: 'origin/main' } } as never] }, { projectId: 'p' });
    expect(on(false)).toBe(false);
    expect(on(true)).toBe(true);
    // A daemon that doesn't say yet: still a PR, as before.
    expect(on(undefined)).toBe(true);
  });
});
