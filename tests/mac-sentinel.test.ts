import { describe, expect, it } from 'vitest';
import { LATER, stepChoices, withoutGitHub, triggerChoices, triggerOfKind, newStep, looksLikeUrl } from '../packages/mac/src/sentinel/sentinel-model.js';

import { type Sentinel } from '../src/core/sentinel/model.js';
import { TriggerSchema } from '../src/core/sentinel/schema.js';
import { StepInputSchema } from '../src/core/sentinel/schema.js';

const sentinel = (over: Partial<Sentinel> & Pick<Sentinel, 'id' | 'name'>): Sentinel => ({
  icon: 'calendar',
  trigger: { kind: 'schedule', every: 'day', at: '07:00', missed: 'catch-up' },
  steps: [],
  access: 'look',
  limits: { minutes: 30, pauseAfter: 3 },
  notify: 'mac',
  paused: false,
  failures: 0,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

const brief = sentinel({ id: 'sn_brief', name: 'Morning brief', projectId: 'api', steps: [{ id: 'a', kind: 'claude', name: 'Read what changed', prompt: 'Brief', where: 'project' }, { id: 'b', kind: 'notify', name: 'Tell me', phone: true }] });
const mac = sentinel({ id: 'sn_mac', name: 'Disk check', trigger: { kind: 'manual' } });
const web = sentinel({ id: 'sn_web', name: 'Watch the web', projectId: 'landing' });

describe('Sentinel on the Mac', () => {
  it('offers only what this Beluga runs: the rest is shown for a later update, or refused by the access', () => {
    const triggers = triggerChoices();
    // Every kind runs now (phase 3): nothing is left for a later update.
    expect(triggers.filter((c) => !c.disabled).map((c) => c.value)).toEqual(['schedule', 'once', 'manual', 'after', 'beluga', 'github', 'stripe', 'uptime', 'sentry', 'webhook', 'computer', 'linear', 'mail', 'calendar']);
    // Plastic only for a Plastic project, or a sentinel already on it.
    expect(triggerChoices({ plastic: true }).map((c) => c.value)).toContain('plastic');
    expect(triggerChoices({ current: 'plastic' }).map((c) => c.value)).toContain('plastic');
    // A one-time trigger starts at the next whole hour on the Mac's clock.
    const now = new Date(2026, 10, 12, 14, 30, 15).getTime();
    const once = triggerOfKind('once', { kind: 'manual' }, now);
    expect(once).toMatchObject({ kind: 'once', missed: 'catch-up' });
    expect(new Date((once as { at: string }).at).getTime()).toBe(new Date(2026, 10, 12, 15, 0).getTime());
    expect(triggers.some((c) => c.description === LATER)).toBe(false);
    expect(triggerOfKind('manual', { kind: 'schedule', every: 'day', at: '07:00', missed: 'skip' })).toEqual({ kind: 'manual' });
    expect(triggerOfKind('schedule', { kind: 'manual' })).toMatchObject({ kind: 'schedule', every: 'day' });
    expect(triggerOfKind('after', { kind: 'manual' })).toEqual({ kind: 'after', sentinelId: '', on: 'failure' });
    expect(triggerOfKind('github', { kind: 'manual' })).toEqual({ kind: 'github', what: 'workflow-failed', minutes: 2 });
    // Every kind's starting trigger is one the daemon takes as it is.
    for (const c of triggers) expect(TriggerSchema.safeParse(triggerOfKind(c.value, { kind: 'manual' })).success).toBe(true);
    // A project kept on Plastic: the two pull request steps are off, with a reason; the rest stay (B2-83).
    expect(stepChoices('ship', true).filter((c) => c.disabled).map((c) => c.kind).sort()).toEqual(['merge', 'pr']);
    expect(stepChoices('ship', true).find((c) => c.kind === 'pr')?.hint).not.toBe(stepChoices('ship').find((c) => c.kind === 'pr')?.hint);
    // No GitHub remote, a git project or one on Plastic: the same two are off; on GitHub, or no project, they stay (B22-53).
    expect([withoutGitHub({ github: false }), withoutGitHub({}), withoutGitHub({ github: true }), withoutGitHub(undefined)]).toEqual([true, true, false, false]);
    // Every new step is one the daemon takes as it is.
    for (const c of stepChoices('ship')) expect(StepInputSchema.safeParse(newStep(c.kind)).success).toBe(true);
  });
});

describe('Sentinel’s events on the Mac', () => {
  it('takes any whole http(s) address to check: localhost and ports too', () => {
    for (const ok of ['http://localhost:3000/health', 'https://example.com', 'https://api.example.com/v1/health?deep=1', 'http://127.0.0.1:8080', 'http://intranet/status']) expect(looksLikeUrl(ok), ok).toBe(true);
    for (const bad of ['', 'example.com', 'ftp://example.com', 'file:///etc/hosts', 'https://', 'http://exa mple.com', 'javascript:alert(1)']) expect(looksLikeUrl(bad), bad).toBe(false);
  });
});
