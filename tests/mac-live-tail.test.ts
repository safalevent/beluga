import { describe, expect, it } from 'vitest';
import type { LogItem } from '../src/core/store.js';
import { READS_AFTER_STEP, STOPPING_FOR, TAKEN_BACK, steeredMessages } from '../src/shared/claude-notices.js';
import { Store, initialState } from '../src/core/store.js';
import { isLiveTurn, withLiveTails } from '../packages/mac/src/chat/live-tail.js';

/** A turn you spoke during goes on below what you said; once it ends it stays where it was drawn (BLG-22). */

type Agent = Extract<LogItem, { type: 'agent' }>;
const chat = (id: string, ts: number): LogItem => ({ id, type: 'chat', channel: 'ws:1', from: 'me', name: 'me', text: id, ts, byAgent: false });
const turn = (id: string, ts: number, more: Partial<Agent> = {}): Agent => ({
  id,
  type: 'agent',
  channel: 'ws:1',
  requestId: id,
  owner: 'me',
  ownerName: 'me',
  requesterName: 'me',
  status: 'tool',
  text: '',
  steps: [],
  subagents: [],
  ts,
  ...more,
});
/** The chat's order: row ids, a split turn's parts marked. */
const order = (rows: readonly LogItem[]) => withLiveTails(rows).map((x) => (x.part ? `${x.row.id}:${x.part.side}` : x.row.id));

describe('withLiveTails', () => {
  it('draws a running turn’s live part below messages sent during it, its head where it began', () => {
    expect(order([chat('ask', 1), turn('c', 2), chat('steer 1', 5), chat('steer 2', 7)])).toEqual(['ask', 'c:head', 'steer 1', 'steer 2', 'c:tail']);
  });
});

describe('one working line per Claude, always its last row (BLG-54)', () => {
  const workingLines = (rows: readonly LogItem[]) => withLiveTails(rows).filter((x) => x.working).length;

  it('never two working lines for one Claude, however many of its cards still say they run', () => {
    const rows = [turn('a', 1, { between: 'thinking' }), chat('x', 2), turn('b', 3), chat('y', 4), turn('c', 5, { between: 'writing', text: 'So far' })];
    expect(workingLines(rows)).toBe(1);
    expect(withLiveTails(rows).at(-1)?.working?.id).toBe('c');
  });
});

describe('a steered message: sent, then read (BLG-54)', () => {
  const said = (id: string, ts: number, request: string): LogItem => ({ ...(chat(id, ts) as Extract<LogItem, { type: 'chat' }>), request });

  it('taken back (Cancel): the message and its card are gone from the chat, and it isn’t a turn', () => {
    const gone = steeredMessages([chat('ask', 1), said('m', 5, 'r2'), turn('n', 5, { requestId: 'r2', status: 'error', text: TAKEN_BACK })]);
    expect(gone.waiting.size).toBe(0);
    expect([...gone.notes].sort()).toEqual(['m', 'n']);
    expect(isLiveTurn({ status: 'error', text: TAKEN_BACK })).toBe(false);
  });

  it('the store: the note goes once its own turn starts, a newer note replaces it, Claude’s words follow', () => {
    const store = new Store(initialState('room', 'auto'));
    const ev = (event: 'text' | 'started', text = '') => store.dispatch({ type: 'agent_event', owner: 'me', requestId: 'r2', requester: 'me', event, text, ts: 1, channel: 'ws:1' });
    const card = () => store.getState().log.find((l) => l.type === 'agent' && l.requestId === 'r2') as Agent;
    ev('text', READS_AFTER_STEP);
    expect(card().text).toBe(READS_AFTER_STEP);
    ev('text', STOPPING_FOR);
    expect(card().text).toBe(STOPPING_FOR);
    ev('started');
    expect(card().text).toBe('');
    ev('text', 'Looking at the retries');
    expect(card().text).toBe('Looking at the retries');
  });
});
