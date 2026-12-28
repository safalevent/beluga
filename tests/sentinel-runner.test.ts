import { describe, expect, it } from 'vitest';
import { brief, setup, until } from './sentinel-fakes.js';

/** A run's steps (docs/sentinel.md §4, "Runner"), with fakes for Claude, its places, the shell and notifications. */

const ended = (s: ReturnType<typeof setup>, runId: string) => () => !['queued', 'running'].includes(s.sentinels.runGet(runId).run.state);

describe('Ask Claude, then Notify me', () => {
  it('asks in a quiet project chat, keeps its conversation, makes its last message the report', async () => {
    const s = setup();
    const made = s.sentinels.create(brief);
    expect(made.paused).toBe(true);
    const run = s.sentinels.start(made.id, 'you');
    await until(() => s.asked.length === 1);
    const asked = s.asked[0]!;
    expect(asked.prompt).toMatch(/^Brief for bob-api on \w{3} \d+ \w{3} \d{4}$/);
    expect(s.made).toEqual([{ kind: 'chat', projectId: 'api', name: expect.stringContaining('Morning brief') }]);
    // While it runs, the conversation's Claude is told it's a sentinel run (your own runs only).
    const told = s.sentinels.forRun(asked.channel, 'p-me')!;
    expect(told).toMatchObject({ inRun: true, access: 'look' });
    expect(told.brief).toContain('This is a run of the whale “Morning brief”');
    expect(told.brief).toContain('<sentinel_trigger>\nYou pressed Run');
    expect(told.brief).toContain('label sentinel:morning-brief');
    expect(told.tools.stop).toBeDefined();
    expect(s.sentinels.forRun(asked.channel, 'p-friend')).toBeUndefined();
    expect(s.store.getState().sentinel.live[run.id]).toEqual({ stepId: made.steps[0]!.id, state: 'running' });
    asked.answer('## 3 commits landed, CI is green\n\n- details');
    await until(ended(s, run.id));
    const detail = s.sentinels.runGet(run.id);
    expect(detail.run).toMatchObject({ state: 'done', headline: '3 commits landed, CI is green', channel: asked.channel });
    expect(detail.run.steps.map((st) => st.state)).toEqual(['done', 'done']);
    expect(detail.run.steps[0]).toMatchObject({ channel: asked.channel, output: '## 3 commits landed, CI is green\n\n- details' });
    expect(detail.report).toBe('## 3 commits landed, CI is green\n\n- details');
    // The Notify step: once, keyed by the run.
    expect(s.notices).toEqual([{ kind: 'done', tag: 'sentinel', title: 'Morning brief', body: '3 commits landed, CI is green', key: run.id, channel: asked.channel }]);
    expect(s.store.getState().sentinel.live).toEqual({});
    // Other runs of yours: a short note, the tools, no stop.
    const other = s.sentinels.forRun('ws:else', 'p-me')!;
    expect(other).toMatchObject({ inRun: false });
    expect(other.brief).toContain('sentinel_create');
    expect(other.tools.stop).toBeUndefined();
  });

  it('a worktree step: a quiet worktree, archived at the end when it made no commit', async () => {
    const s = setup({ reply: () => 'Updated 3 dependencies' });
    const made = s.sentinels.create({ name: 'Deps', projectId: 'api', access: 'work', steps: [{ kind: 'claude', where: 'worktree', prompt: 'Update' }] });
    const run = s.sentinels.start(made.id, 'you');
    await until(ended(s, run.id));
    expect(s.made[0]).toMatchObject({ kind: 'worktree', projectId: 'api', name: expect.stringMatching(/^whale Deps \d{6}$/) });
    expect(s.sentinels.runGet(run.id).run).toMatchObject({ worktreeId: 'w1', state: 'done' });
    expect(s.archived).toEqual(['w1']);
  });

  it('a worktree with commits stays', async () => {
    const s = setup({ reply: () => 'Fixed', changes: true });
    const run = s.sentinels.start(s.sentinels.create({ name: 'Fix', projectId: 'api', access: 'work', steps: [{ kind: 'claude', where: 'worktree', prompt: 'Fix' }] }).id, 'you');
    await until(ended(s, run.id));
    expect(s.archived).toEqual([]);
  });
});

describe('Run a script', () => {
  it('a non-zero exit fails the run with the output’s end; the steps after it are skipped', async () => {
    const s = setup();
    const made = s.sentinels.create({ name: 'Tests', projectId: 'api', steps: [{ kind: 'script', command: 'npm test', cwd: 'project', timeoutSec: 60 }, { kind: 'notify', phone: false }] });
    // A second sentinel with its own failing shell.
    const failing = setup({ shell: async () => ({ exitCode: 1, output: 'FAIL tests/webhooks.test.ts\nExpected 1 charge, got 2\n', truncated: false, timedOut: false, ms: 900 }) });
    const f = failing.sentinels.create({ name: 'Tests', projectId: 'api', steps: [{ kind: 'script', command: 'npm test', cwd: 'project', timeoutSec: 60 }, { kind: 'notify', phone: false }] });
    const run = failing.sentinels.start(f.id, 'you');
    await until(ended(failing, run.id));
    const r = failing.sentinels.runGet(run.id).run;
    expect(r.state).toBe('failed');
    expect(r.why).toBe('exit 1: FAIL tests/webhooks.test.ts\nExpected 1 charge, got 2');
    expect(r.headline).toBe('Run a script: exit 1: FAIL tests/webhooks.test.ts');
    expect(r.steps.map((st) => st.state)).toEqual(['failed', 'skipped']);
    expect(failing.notices).toEqual([{ kind: 'problems', tag: 'sentinel', title: 'Tests failed', body: r.headline, key: `${run.id}:failed` }]);
    // A script-only run that passes gets Beluga's own headline.
    const ok = s.sentinels.start(made.id, 'you');
    await until(ended(s, ok.id));
    expect(s.sentinels.runGet(ok.id).run.headline).toBe('Script ran · 2.1 s · exit 0');
  });
});
