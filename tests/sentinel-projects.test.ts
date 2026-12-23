import { describe, expect, it } from 'vitest';
import type { PrLook, SentinelGitHub } from '../src/core/sentinel/runner.js';
import { setup, until } from './sentinel-fakes.js';

/** One run in several projects (docs/sentinel.md §1): each step in its own, each project its own worktree and pull request. */

describe('steps in several projects', () => {
  it('Codex looks in one, Claude fixes two from what it said; each gets its pull request, and only the one asked for merges', async () => {
    const merged: number[] = [];
    const prs = new Map<string, number>();
    const github: SentinelGitHub = {
      openPr: async (id) => (prs.set(id, 40 + prs.size), { number: prs.get(id)!, url: `https://x/${prs.get(id)}` }),
      look: async (_w, number) => ({ number, url: '', state: 'OPEN', draft: false, conflicts: false, checks: 'passing', failed: [], count: 1, head: `head-${number}` }) satisfies PrLook,
      review: async (where) => ({ verdict: 'ship', line: 'Fine', head: `head-${prs.get(where.workspaceId!)}` }),
      merge: async (_w, pr) => (merged.push(pr.number), true),
    };
    const s = setup({ github, changes: true, reply: (a) => (a.prompt.includes('Find') ? 'The cause is the date parser' : 'Fixed') });
    const at = (name: string) => ({ in: { name } });
    const made = s.sentinels.create({
      name: 'Fix both',
      access: 'ship',
      steps: [
        { kind: 'claude', name: 'Cause', where: 'project', prompt: 'Find it', runtime: 'codex', ...at('bob-api') },
        { kind: 'claude', name: 'Fix api', where: 'worktree', prompt: 'Fix: {{steps.Cause}}', runtime: 'claude', ...at('bob-api') },
        { kind: 'claude', name: 'Fix site', where: 'worktree', prompt: 'Fix: {{steps.Cause}}', runtime: 'claude', ...at('landing') },
        { kind: 'pr', name: 'PR api', ...at('bob-api') },
        { kind: 'pr', name: 'PR site', ...at('landing') },
        { kind: 'merge', name: 'Merge api', require: { checks: true, approval: true }, method: 'squash', ...at('bob-api') },
      ],
    });
    const run = s.sentinels.start(made.id, 'you');
    await until(() => s.sentinels.runGet(run.id).run.state === 'needs-you');
    expect(s.made.map((m) => [m.kind, m.projectId])).toEqual([['chat', 'api'], ['worktree', 'api'], ['worktree', 'land']]);
    expect(s.asked[2]!.prompt).toContain('The cause is the date parser');
    // What waits for you is the pull request it asks about, not the last one opened.
    expect(s.sentinels.runGet(run.id).run).toMatchObject({ pr: { number: 40 }, works: [{ projectId: 'api', pr: { number: 40 } }, { projectId: 'land', pr: { number: 41 } }] });
    await s.sentinels.decide(run.id, 'merge');
    await until(() => s.sentinels.runGet(run.id).run.state === 'done');
    expect(merged).toEqual([40]);
  });

  it('a project that isn’t on this computer fails its step in words, and nothing runs elsewhere instead', async () => {
    const s = setup({ reply: () => 'ok' });
    const run = s.sentinels.start(s.sentinels.create({ name: 'x', projectId: 'api', steps: [{ kind: 'claude', name: 'Look', where: 'project', prompt: 'Look', in: { name: 'gone' } }] }).id, 'you');
    await until(() => s.sentinels.runGet(run.id).run.state === 'failed');
    expect(s.sentinels.runGet(run.id).run.why).toContain('the project gone isn’t on');
    expect(s.asked).toEqual([]);
  });
});
