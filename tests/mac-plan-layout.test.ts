import { describe, expect, it } from 'vitest';
import type { Plan, PlansState } from '../src/core/plans/model.js';
import { Store, initialState } from '../src/core/store.js';
import { CHAT_MIN, DEFAULT_PLAN_LAYOUT, FRAME_MARGIN, PLAN_GAPS, firstFraming, milestoneRoute, placeMilestones, readPlanLayout } from '../packages/mac/src/plans/plan-layout.js';

describe('the plan graph’s geometry', () => {
  it('places rows top to bottom, centred, a row under the milestones it waits on', () => {
    const sizes = new Map([
      ['a', { width: 400, height: 300 }],
      ['b', { width: 400, height: 200 }],
      ['c', { width: 300, height: 100 }],
      ['d', { width: 300, height: 100 }],
    ]);
    const at = placeMilestones([['a', 'b'], ['c', 'd']], sizes, new Map([['c', ['b']], ['d', ['a']]]));
    expect(at.get('a')).toEqual({ x: PLAN_GAPS.pad, y: PLAN_GAPS.pad, width: 400, height: 300 });
    expect(at.get('b')!.x).toBe(PLAN_GAPS.pad + 400 + PLAN_GAPS.side);
    // Each only as low as what it waits on: c under b (200 tall), d under a (300 tall).
    expect(at.get('c')!.y).toBe(PLAN_GAPS.pad + 200 + PLAN_GAPS.row);
    expect(at.get('d')!.y).toBe(PLAN_GAPS.pad + 300 + PLAN_GAPS.row);
    // d waits on a (left), c on b (right): d goes first, each under its own.
    expect(at.get('d')!.x).toBeLessThan(at.get('c')!.x);
    expect(at.get('d')!.x + 150).toBe(at.get('a')!.x + 200);
  });

  it('never runs a line across a milestone in its way', () => {
    const tall = { x: 400, y: 0, width: 300, height: 400 };
    const route = milestoneRoute({ x: 100, y: 100 }, { x: 800, y: 600 }, 150, 550, [tall]);
    for (let i = 1; i < route.length; i++) {
      const [p, q] = [route[i - 1]!, route[i]!];
      const hits = Math.max(p.x, q.x) > tall.x && Math.min(p.x, q.x) < tall.x + tall.width && Math.max(p.y, q.y) > tall.y && Math.min(p.y, q.y) < tall.y + tall.height;
      expect(hits).toBe(false);
    }
  });
});

describe('how the canvas opens', () => {
  // Groundwork and Ship side by side, Build it under them: the demo's draft, as the canvas lays it out.
  const places = new Map([
    ['ground', { x: 133, y: 0, width: 340, height: 400 }],
    ['ship', { x: 529, y: 0, width: 340, height: 400 }],
    ['build', { x: 0, y: 488, width: 608, height: 392 }],
  ]);
  const all = ['ground', 'build', 'ship'];
  const page = { width: 812, height: 761 };
  const ask = { places, all, open: [] as string[], waiting: [] as string[] };
  /** Where a milestone lands in the box. */
  const at = (v: { x: number; y: number; zoom: number }, id: string) => {
    const b = places.get(id)!;
    return { left: v.x + b.x * v.zoom, right: v.x + (b.x + b.width) * v.zoom, top: v.y + b.y * v.zoom, bottom: v.y + (b.y + b.height) * v.zoom };
  };

  it('shows the whole plan when it reads, as large as fits', () => {
    const v = firstFraming(page, ask)!;
    expect(v.zoom).toBeCloseTo((761 - FRAME_MARGIN.top - FRAME_MARGIN.side) / 880);
    expect(at(v, 'ground').top).toBeCloseTo(FRAME_MARGIN.top);
    expect(at(v, 'build').bottom).toBeLessThanOrEqual(761);
  });
});

describe('plan page layout', () => {
  it('reads older and broken saves as the defaults', () => {
    expect(readPlanLayout(undefined)).toEqual(DEFAULT_PLAN_LAYOUT);
    expect(readPlanLayout({ display: 'outline', chat: false })).toEqual({ ...DEFAULT_PLAN_LAYOUT, display: 'outline' });
    expect(readPlanLayout({ closed: ['a', 3, 'b'], chatWidth: 'wide' })).toEqual({ ...DEFAULT_PLAN_LAYOUT, closed: ['a', 'b'] });
    expect(readPlanLayout({ chatWidth: 120 }).chatWidth).toBe(CHAT_MIN);
  });
});

describe('a plan’s own conversation', () => {
  const plans = (...list: Array<Pick<Plan, 'home' | 'status'>>): PlansState => ({ enabled: true, style: '', plans: list as unknown as Plan[] });

  it('is never left in plan mode, even when it had it on before (KLD-66)', () => {
    const store = new Store(initialState('room'));
    // Older state: plan mode switched on in two conversations, before either was a plan's home.
    store.dispatch({ type: 'plan_mode', channel: 'ws:a', on: true });
    store.dispatch({ type: 'plan_mode', channel: 'ws:b', on: true });
    // Plans load (a restart) with ws:a as a live plan's home: its plan mode goes, ws:b keeps it.
    store.dispatch({ type: 'plans_init', state: plans({ home: 'ws:a', status: 'active' }) });
    expect(store.getState().planMode).toEqual({ 'ws:b': true });
    // ws:b becomes a plan's home: off too.
    store.dispatch({ type: 'plan_put', plan: { id: 'p2', home: 'ws:b', status: 'draft' } as unknown as Plan });
    expect(store.getState().planMode).toEqual({});
  });
});
