import { describe, expect, it } from 'vitest';
import { SENTINEL_TOOL_NAMES, createSentinelToolDefs } from '../src/agent/sentinel-tools.js';
import { decideTool } from '../src/agent/policy.js';
import { attachSentinel } from '../src/core/sentinel/registry.js';
import { RECIPES } from '../src/core/sentinel/recipes.js';
import { accessAllows } from '../src/core/sentinel/model.js';
import type { Session } from '../src/core/session.js';
import { API, parseArgs } from '../src/ipc/api.js';
import { SENTINEL_HANDLERS } from '../src/ipc/sentinel-handlers.js';
import { PHONE } from '../src/companion/coverage.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** Claude's beluga_sentinel tools, the API's sentinel.* methods, and the recipes. */

type Handler = (a: unknown, e: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
const call = (defs: ReturnType<typeof createSentinelToolDefs>, name: string, args: unknown) => (defs.find((d) => d.name === name)!.handler as Handler)(args, {});

/** What only a run has, a thought (conclude), and one that thinks by itself (think_again). */
const ONLY_IN_A_RUN = /sentinel_(stop|tell_user|ask_user)$/;
const ANYWHERE = SENTINEL_TOOL_NAMES.filter((n) => !ONLY_IN_A_RUN.test(n) && !/sentinel_(conclude|think_again)$/.test(n));

describe('beluga_sentinel', () => {
  it('your own runs get the tools, never asking; sentinel_stop only inside a run', async () => {
    const s = setup();
    const outside = createSentinelToolDefs(s.sentinels.forRun('ws:else', 'p-me')!.tools);
    expect(outside.map((d) => `mcp__beluga_sentinel__${d.name}`)).toEqual(ANYWHERE);
    // Every sentinel tool just runs, deleting one or its runs too.
    for (const name of SENTINEL_TOOL_NAMES) expect(decideTool(name, {}, { cwd: '/tmp', roots: [], autoEdit: false })).toBe('allow');
    // A friend's runs get nothing.
    expect(s.sentinels.forRun('ws:else', 'p-friend')).toBeUndefined();

    const run = s.sentinels.start(s.sentinels.create(brief).id, 'you');
    await until(() => s.asked.length === 1);
    const inside = createSentinelToolDefs(s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!.tools);
    expect(inside.map((d) => `mcp__beluga_sentinel__${d.name}`)).toEqual([...SENTINEL_TOOL_NAMES.filter((n) => ONLY_IN_A_RUN.test(n)), 'mcp__beluga_sentinel__sentinel_think_again', ...ANYWHERE]);
    // A sentinel run never turns one on, nor runs a paused one: what it read could steer it.
    const other = s.sentinels.create({ ...brief, name: 'Other' });
    expect(await call(inside, 'sentinel_resume', { id: other.id })).toMatchObject({ isError: true });
    expect(await call(inside, 'sentinel_run', { id: other.id })).toMatchObject({ isError: true });
    expect(s.sentinels.need(other.id).paused).toBe(true);
    expect((await call(inside, 'sentinel_stop', { reason: 'nothing new' })).content[0]!.text).toMatch(/^Noted/);
    s.asked[0]!.answer('Nothing new.');
    await until(() => s.sentinels.runGet(run.id).run.state === 'skipped');
  });

  it('sentinel_create sets one up, paused, its project by name, and links it', async () => {
    const s = setup();
    const defs = createSentinelToolDefs(s.sentinels.forRun('ws:else', 'p-me')!.tools);
    const res = await call(defs, 'sentinel_create', {
      name: 'Issues to tasks',
      project: 'bob-api',
      trigger: { kind: 'schedule', every: 'week', at: '08:00', days: [1, 2, 3, 4, 5], missed: 'catch-up' },
      steps: [{ kind: 'claude', name: 'Triage', where: 'project', prompt: 'Read new issues and make tasks' }, { kind: 'notify', name: 'Tell me' }],
    });
    const made = s.sentinels.list()[0]!;
    expect(res.content[0]!.text).toBe(`Made “Issues to tasks” (Every weekday at 8:00), paused: \`sentinel:${made.id}\`. Its steps: Triage (step ${made.steps[0]!.id}), Tell me (step ${made.steps[1]!.id}). It runs once it is on: the user turns it on from its page, or you do with sentinel_resume when they ask.`);
    expect(made).toMatchObject({ projectId: 'api', paused: true, access: 'look', steps: [{ kind: 'claude', name: 'Triage' }, { kind: 'notify', phone: false }] });
    const bad = await call(defs, 'sentinel_create', { name: 'X', project: 'nope', trigger: { kind: 'manual' }, steps: [{ kind: 'notify', name: 'n' }] });
    expect(bad).toMatchObject({ isError: true, content: [{ text: "There's no project nope" }] });
  });

  it('sentinel_list, sentinel_run, sentinel_pause and sentinel_resume', async () => {
    const s = setup({ reply: () => 'Done it' });
    const made = s.sentinels.create(brief);
    const defs = createSentinelToolDefs(s.sentinels.forRun('ws:else', 'p-me')!.tools);
    expect((await call(defs, 'sentinel_list', {})).content[0]!.text).toBe(`Morning brief · called ${made.bot!.name} · Every day at 7:00 · paused · Look · \`sentinel:${made.id}\``);
    // Your own agent runs a paused one as your Run Now would: it stays paused.
    expect((await call(defs, 'sentinel_run', { id: 'Morning brief' })).content[0]!.text).toBe(`Started “Morning brief” (\`sentinel:${made.id}\`). It stays paused: sentinel_resume turns it on.`);
    await until(() => s.sentinels.runsOf(made.id)[0]?.state === 'done');
    expect(s.sentinels.runsOf(made.id)[0]).toMatchObject({ by: 'claude', trigger: { summary: 'Your Claude ran it' } });
    expect(s.sentinels.need(made.id).paused).toBe(true);
    expect((await call(defs, 'sentinel_list', {})).content[0]!.text).toContain('last run done: Done it');
    // It turns one on, and pauses it.
    expect((await call(defs, 'sentinel_resume', { id: 'morning brief' })).content[0]!.text).toMatch(/^“Morning brief” is on \(`sentinel:.+`\): Every day at 7:00, next /);
    expect(s.sentinels.need(made.id).paused).toBe(false);
    expect((await call(defs, 'sentinel_resume', { id: made.id })).content[0]!.text).toBe('“Morning brief” is on already');
    expect((await call(defs, 'sentinel_pause', { id: made.id })).content[0]!.text).toBe('“Morning brief” is paused; sentinel_resume or its page turns it back on');
    expect(s.sentinels.need(made.id).paused).toBe(true);
    // An external agent never turns one on, nor runs a paused one.
    const ext = s.sentinels.toolsForAgent(() => true).tools;
    expect(() => ext.resume(made.id)).toThrow();
    expect(() => ext.run(made.id)).toThrow();
  });
});

describe('the sentinel.* API', () => {
  it('works through the session; phase 3’s webhooks say so in words', async () => {
    const s = setup({ reply: () => 'ok' });
    const session = {} as Session;
    attachSentinel(session, s.sentinels);
    const made = SENTINEL_HANDLERS['sentinel.create'](session, ...parseArgs('sentinel.create', [{ name: 'From the API', projectId: 'api', steps: [{ kind: 'script', command: 'npm test' }] }]));
    expect(made).toMatchObject({ paused: true, steps: [{ kind: 'script', cwd: 'project', timeoutSec: 120, name: 'Run a script' }] });
    const updated = SENTINEL_HANDLERS['sentinel.update'](session, made.id, { name: 'Renamed', projectId: null });
    expect(updated.name).toBe('Renamed');
    expect(updated.projectId).toBeUndefined();
    const copy = SENTINEL_HANDLERS['sentinel.duplicate'](session, made.id);
    expect(copy).toMatchObject({ name: 'Renamed copy', paused: true });
    expect(SENTINEL_HANDLERS['sentinel.setRunAtOnce'](session, 3)).toBe(3);
    expect(() => (SENTINEL_HANDLERS['sentinel.rotateSecret'] as (s: Session, ...a: unknown[]) => unknown)(session, made.id)).toThrow('doesn’t start from a webhook');
    expect(() => (SENTINEL_HANDLERS['sentinel.webhookUrl'] as (s: Session, ...a: unknown[]) => unknown)(session, made.id)).toThrow('doesn’t start from a webhook');
    const run = SENTINEL_HANDLERS['sentinel.run'](session, made.id);
    expect(run.by).toBe('you');
    await until(() => SENTINEL_HANDLERS['sentinel.runGet'](session, run.id).run.state !== 'running');
    expect(SENTINEL_HANDLERS['sentinel.runs'](session, made.id)).toHaveLength(1);
    await expect(SENTINEL_HANDLERS['sentinel.decide'](session, run.id, 'merge')).rejects.toThrow('isn’t waiting for you');
    SENTINEL_HANDLERS['sentinel.remove'](session, made.id);
    expect(s.store.getState().sentinel.items.map((i) => i.id)).toEqual([copy.id]);
  });

  it('the phone may run, pause, put a change back, read runs, list a chat’s schedules, decide, and answer a friend; the rest is the Mac’s', () => {
    const methods = Object.keys(API).filter((m) => m.startsWith('sentinel.'));
    expect(methods.filter((m) => PHONE[m as keyof typeof PHONE] === 'phone').sort()).toEqual(['sentinel.answer', 'sentinel.dataList', 'sentinel.decide', 'sentinel.document', 'sentinel.documentOpen', 'sentinel.fileOpen', 'sentinel.forChat', 'sentinel.metricRead', 'sentinel.pause', 'sentinel.putBack', 'sentinel.run', 'sentinel.runFileOpen', 'sentinel.runGet', 'sentinel.runRow', 'sentinel.runs', 'sentinel.shareAnswer', 'sentinel.shareSend', 'sentinel.shareUse', 'sentinel.signStorage', 'sentinel.storageOpen']);
  });
});

describe('recipes', () => {
  it('each has what its steps need, and a fixer runs after the nightly tests fail', () => {
    for (const r of RECIPES) {
      const steps = r.sentinel.steps ?? [];
      // Every recipe ends by telling you (one for numbers, by keeping them), and what it does fits the access it asks for.
      expect(steps.at(-1)?.kind).toBe(r.group === 'numbers' ? 'measure' : 'notify');
      for (const st of steps) expect(accessAllows(r.sentinel.access ?? 'look', st.kind, st.kind === 'claude' ? st.where : undefined)).toBe(true);
      // A pull request needs the worktree a Claude step before it made.
      const pr = steps.findIndex((st) => st.kind === 'pr');
      if (pr >= 0) expect(steps.slice(0, pr).some((st) => st.kind === 'claude' && st.where === 'worktree')).toBe(true);
      // Material from outside is never instructions.
      for (const st of steps) if (st.kind === 'claude' && /\{\{(trigger\.json|previous)\}\}/.test(st.prompt)) expect(st.prompt).toMatch(/material/);
    }
    expect(RECIPES.find((r) => r.id === 'fix-and-ship')?.sentinel.steps?.find((st) => st.kind === 'merge')).toMatchObject({ require: { checks: true, approval: true } });
    const nightly = RECIPES.find((r) => r.id === 'nightly-tests')!;
    expect(nightly.then?.on).toBe('failure');
  });
});

