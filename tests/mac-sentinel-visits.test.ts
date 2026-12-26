import { describe, expect, it } from 'vitest';
import type { AppState } from '../src/core/store.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import { nextVisit, seenHere } from '../packages/mac/src/sentinel/bot/visits.js';

/** Which whale comes by in the corner, and with what (docs/sentinel-bots.md, One comes by). */

const NOW = 1_700_000_000_000;
type St = Pick<AppState, 'log' | 'sentinel' | 'view'>;
const whale = (id: string, notify = 'mac', visits?: boolean) => ({ id, name: id, notify, bot: { name: id, species: 'blue', tint: 'coal', ...(visits === undefined ? {} : { visits }) } });
const said = (id: string, by: string, ago: number, runId?: string) => ({ type: 'chat', id, channel: botChannel(by), text: id, ts: NOW - ago, bot: { kind: 'run', ...(runId ? { runId } : {}) } });
const state = (items: unknown[], log: unknown[], over: { view?: unknown; chats?: unknown[]; runs?: unknown[] } = {}): St =>
  ({ log, view: over.view ?? { kind: 'overview' }, sentinel: { items, runs: over.runs ?? [], chats: { chats: over.chats ?? [] } } }) as unknown as St;
const next = (st: St, been: string[] = []) => nextVisit(st, new Set(been), NOW - 60_000, NOW)?.key;

describe('who comes by', () => {
  const log = [said('a1', 'a', 50), said('b1', 'b', 40), said('a2', 'a', 30), said('a3', 'a', 20)];
  const two = [whale('a'), whale('b')];

  it('each whale with its newest news only: what came before it never follows', () => {
    expect(next(state(two, log))).toBe('a3');
    expect(next(state(two, log), ['a3'])).toBe('b1');
    expect(next(state(two, log), ['a3', 'b1'])).toBeUndefined();
    expect(next(state(two, [...log, said('a4', 'a', 10)]), ['a3', 'b1'])).toBe('a4');
  });

  it('what you saw where it is does not come by after; a page shows only its own whale’s', () => {
    const seen = (view: unknown) => seenHere(state(two, log, { view }), new Set(), NOW - 60_000, NOW);
    expect(seen({ kind: 'sentinel' })).toEqual(['a3', 'b1']);
    expect(seen({ kind: 'sentinel_page', id: 'b' })).toEqual(['b1']);
    const waiting = state(two, [said('a1', 'a', 10, 'r')], { view: { kind: 'sentinel' }, runs: [{ id: 'r', state: 'needs-you' }] });
    expect(seenHere(waiting, new Set(), NOW - 60_000, NOW)).toEqual([]);
    expect(seen({ kind: 'dashboard' })).toEqual([]);
    expect(seen({ kind: 'overview' })).toEqual([]);
  });

  it('notifications off: no news, but what waits for you still comes; its own switch wins', () => {
    const ask = [{ sentinelId: 'a', ask: { id: 'q', text: 'May I?', at: NOW - 5 } }];
    const news = [said('a1', 'a', 10, 'r')];
    expect(next(state([whale('a', 'off')], news))).toBeUndefined();
    expect(next(state([whale('a', 'off')], news, { runs: [{ id: 'r', state: 'needs-you' }] }))).toBe('a1');
    expect(next(state([whale('a', 'off')], news, { chats: ask }))).toBe('q');
    expect(next(state([whale('a', 'off', true)], news))).toBe('a1');
    expect(next(state([whale('a', 'mac', false)], news, { chats: ask }))).toBeUndefined();
  });
});
