import { describe, expect, it } from 'vitest';
import { QuestionBroker } from '../src/core/questions.js';
import { type LogItem, Store, initialState, planLineText } from '../src/core/store.js';
import { isPlanItem } from '../packages/mac/src/chat/plan-model.js';

/** A plan you answered stays in its chat: what you approved, or what you asked to change. */

const broker = (store: Store, sent: unknown[] = []) =>
  new QuestionBroker({
    store,
    selfId: () => 'me',
    send: (b) => (sent.push(b), true),
    timeoutMs: () => 60_000,
    toast: () => undefined,
  });
const plans = (store: Store, channel: string) => store.getState().log.filter((l): l is Extract<LogItem, { type: 'system' }> => l.channel === channel && isPlanItem(l));
const qidIn = (store: Store, channel: string) => store.getState().questions.find((q) => q.channel === channel)!.qid;

describe('a plan you answered stays in the chat', () => {
  it('approved: the plan as it was, marked approved, and Claude is told yes', async () => {
    const store = new Store(initialState('r'));
    const b = broker(store);
    const answer = b.ask('me', 'r1', 'ws:w', {
      kind: 'plan',
      plan: '## Steps\n1. Do it\n2. Test it',
    });
    b.answer(qidIn(store, 'ws:w'), {
      kind: 'plan',
      approve: true,
      feedback: '',
    });
    expect(await answer).toEqual({ kind: 'plan', approve: true, feedback: '' });
    const [line, ...more] = plans(store, 'ws:w');
    expect(more).toEqual([]);
    expect(line!.plan).toEqual({
      plan: '## Steps\n1. Do it\n2. Test it',
      outcome: 'approved',
    });
    expect(line!.text).toBe(planLineText(line!.plan!));
    expect(line!.text.startsWith('Plan approved\n\n## Steps')).toBe(true);
    expect(store.getState().questions).toEqual([]);
  });

  it("a friend's plan you answer is kept on your side too", () => {
    const store = new Store(initialState('r'));
    const sent: unknown[] = [];
    const b = broker(store, sent);
    b.track('r9', 'mia', 'ws:shared');
    b.onQuestion('mia', {
      kind: 'agent_question',
      requestId: 'r9',
      qid: 'q9',
      channel: 'ws:shared',
      question: { kind: 'plan', plan: 'Their plan' },
    } as never);
    b.answer('q9', { kind: 'plan', approve: true, feedback: '' });
    expect(sent).toHaveLength(1);
    expect(plans(store, 'ws:shared')[0]!.plan!.outcome).toBe('approved');
  });

  it('terminal control characters never reach the kept plan', () => {
    const store = new Store(initialState('r'));
    const b = broker(store);
    void b.ask('me', 'r1', 'ws:w', { kind: 'plan', plan: 'ok\u001b[2Jdone' });
    b.answer(qidIn(store, 'ws:w'), {
      kind: 'plan',
      approve: false,
      feedback: 'no\u0007',
    });
    const m = plans(store, 'ws:w')[0]!.plan!;
    expect(m.plan).toBe('ok[2Jdone');
    expect(m.feedback).toBe('no');
  });
});
