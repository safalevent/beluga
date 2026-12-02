import { describe, expect, it } from 'vitest';
import { describeWindow, fromPercent, fromRateLimitEvent, fromUsageResponse, toMs, toPct } from '../src/agent/runtime/claude/usage.js';
import { initialAppState as initialState, reduceApp as reduce } from '../src/client/screen.js';
import { CLAUDE_AGENT, NamedUsageWindow, type PeerInfo, ProviderUsage } from '../src/protocol.js';
import { usageFor, withUsage } from '../src/agent/usage.js';
import { usageViews } from '../src/companion/views.js';
import { windowsOf } from '../src/ui/usage-cards.js';
import { personMenu } from '../src/ui/menus.js';

describe('usage', () => {
  it('normalizes percentages and timestamps', () => {
    expect(toPct(0.42)).toBe(42);
    expect(toPct(42)).toBe(42);
    expect(toPct(140)).toBe(100);
    expect(toPct(null)).toBeUndefined();
    expect(toMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(toMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(toMs('2026-10-17T12:00:00Z')).toBe(Date.parse('2026-10-17T12:00:00Z'));
    expect(toMs('nope')).toBeUndefined();
    expect(toMs(undefined)).toBeUndefined();
  });

  it('maps streamed rate-limit events', () => {
    expect(fromRateLimitEvent({ rateLimitType: 'five_hour', utilization: 0.5, resetsAt: 1_700_000_000 })).toEqual({ fiveHour: { pct: 50, resetsAt: 1_700_000_000_000 } });
    expect(fromRateLimitEvent({ rateLimitType: 'seven_day', utilization: 12 })).toEqual({ week: { pct: 12, resetsAt: undefined } });
    expect(fromRateLimitEvent({ rateLimitType: 'overage', utilization: 1 })).toBeUndefined();
    expect(fromRateLimitEvent({ rateLimitType: 'five_hour' })).toBeUndefined();
  });

  it('maps the /usage response', () => {
    const res = {
      subscription_type: 'max',
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 3, resets_at: '2026-10-17T15:10:00Z' }, seven_day: { utilization: 38, resets_at: null } },
    };
    expect(fromUsageResponse(res, 5)).toEqual({
      plan: 'max',
      fiveHour: { pct: 3, resetsAt: Date.parse('2026-10-17T15:10:00Z') },
      week: { pct: 38, resetsAt: undefined },
      updatedAt: 5,
    });
    // Already percent: 1 is 1% (a fresh 5-hour session), never read as a fraction (100%).
    const low = { ...res, rate_limits: { five_hour: { utilization: 1, resets_at: null }, seven_day: { utilization: 0.5, resets_at: null } } };
    expect(fromUsageResponse(low, 5)).toMatchObject({ fiveHour: { pct: 1 }, week: { pct: 1 } });
    expect(fromPercent(null)).toBeUndefined();
    expect(fromPercent(140)).toBe(100);
    expect(fromUsageResponse({ subscription_type: null, rate_limits_available: false, rate_limits: null })).toBeUndefined();
    expect(describeWindow(undefined)).toBe('–');
    expect(describeWindow({ pct: 3 })).toBe('3%');
    expect(describeWindow({ pct: 3, resetsAt: Date.parse('2026-10-17T15:10:00Z') })).toMatch(/^3% · resets /);
  });

  it('maps a weekly window per model from the /usage response', () => {
    const base = { subscription_type: 'max', rate_limits_available: true };
    const week = { utilization: 40, resets_at: '2026-12-06T08:00:00Z' };
    const fable = { display_name: 'Fable', utilization: 62, resets_at: '2026-12-06T08:00:00Z' };
    const withModels = fromUsageResponse({ ...base, rate_limits: { seven_day: week, model_scoped: [fable] } }, 5);
    expect(withModels?.week).toEqual({ pct: 40, resetsAt: Date.parse('2026-12-06T08:00:00Z') });
    expect(withModels?.windows).toEqual([{ label: 'Fable weekly', pct: 62, resetsAt: Date.parse('2026-12-06T08:00:00Z') }]);
    // No list (an answer from cached data): nothing said, so what's known is kept.
    expect(fromUsageResponse({ ...base, rate_limits: { seven_day: week } }, 5)).not.toHaveProperty('windows');
    expect(fromUsageResponse({ ...base, rate_limits: { seven_day: week, seven_day_sonnet: { utilization: 9, resets_at: null } } }, 5)).not.toHaveProperty('windows');
    // An empty list: the plan has no window per model, so none is left on the card.
    expect(fromUsageResponse({ ...base, rate_limits: { seven_day: week, model_scoped: [] } }, 5)?.windows).toEqual([]);
    // A row without a number is left out; 1 is 1%, never a fraction.
    const rows = [{ display_name: 'Fable', utilization: null, resets_at: null }, { display_name: 'Opus', utilization: 1, resets_at: null }];
    expect(fromUsageResponse({ ...base, rate_limits: { model_scoped: rows } }, 5)?.windows).toEqual([{ label: 'Opus weekly', pct: 1 }]);
    // The older fixed pair fills in a model the list doesn't have, and never doubles one it has.
    const legacy = { model_scoped: [{ display_name: 'Sonnet', utilization: 20, resets_at: null }], seven_day_sonnet: { utilization: 99, resets_at: null }, seven_day_opus: { utilization: 7, resets_at: null } };
    expect(fromUsageResponse({ ...base, rate_limits: legacy }, 5)?.windows).toEqual([{ label: 'Sonnet weekly', pct: 20 }, { label: 'Opus weekly', pct: 7 }]);
    // Bounded for the wire: six windows, labels of 32 characters.
    const many = Array.from({ length: 9 }, (_, i) => ({ display_name: `Model ${i} ${'x'.repeat(40)}`, utilization: i, resets_at: null }));
    const bounded = fromUsageResponse({ ...base, rate_limits: { model_scoped: many } }, 5)!.windows!;
    expect(bounded).toHaveLength(6);
    expect(ProviderUsage.safeParse({ ...fromUsageResponse({ ...base, rate_limits: { model_scoped: many } }, 5), agent: CLAUDE_AGENT }).success).toBe(true);
    expect(bounded.every((w) => NamedUsageWindow.safeParse(w).success)).toBe(true);
  });

  it('keeps the windows per model when a run reports one window, and shows them on the card', () => {
    let p = withUsage({}, CLAUDE_AGENT, { plan: 'max', week: { pct: 40 }, windows: [{ label: 'Fable weekly', pct: 62 }] }, 1);
    p = withUsage(p, CLAUDE_AGENT, fromRateLimitEvent({ rateLimitType: 'seven_day', utilization: 41 })!, 2);
    expect(usageFor(p, 'claude')).toMatchObject({ week: { pct: 41 }, windows: [{ label: 'Fable weekly', pct: 62 }] });
    expect(windowsOf(usageFor(p, 'claude')).map((w) => [w.label, w.pct])).toEqual([['Weekly', 41], ['Fable weekly', 62]]);
    expect(usageViews(p, undefined)[0]?.windows.map((w) => w.label)).toEqual(['Week', 'Fable weekly']);
    // The plan stopped having them: gone from the card.
    p = withUsage(p, CLAUDE_AGENT, { windows: [] }, 3);
    expect(windowsOf(usageFor(p, 'claude')).map((w) => w.label)).toEqual(['Weekly']);
  });

  it('shows usage in the person menu', () => {
    const peers: PeerInfo[] = [
      { peerId: 'me', name: 'kay', agent: true, shares: [] },
      { peerId: 'b', name: 'bob', agent: true, shares: [], usage: { plan: 'pro', fiveHour: { pct: 42 }, week: { pct: 10 }, updatedAt: 1 } },
    ];
    const s = reduce(reduce(initialState('r'), { type: 'peers', peers }), { type: 'welcome', self: peers[0]! });
    const menu = personMenu(s, 1)!;
    expect(menu.intro.join('\n')).toContain('Claude plan usage (pro):  5-hour 42%   ·   week 10%');
    expect(menu.intro.join('\n')).toContain('How much do you trust bob? Now: Ask me each time.');
    const full = reduce(s, { type: 'trust_level', peerId: 'b', level: 'full' });
    expect(personMenu(full, 1)!.intro.join('\n')).toContain('Now: Full trust');
    expect(reduce(full, { type: 'peers', peers: [peers[0]!] }).levels).toEqual({}); // re-applied from saved choices when they return
  });
});
