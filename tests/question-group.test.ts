import { describe, expect, it } from 'vitest';
import { agyAnswerPrompt } from '../src/agent/runtime/antigravity/questions.js';
import type { PendingQuestion } from '../src/core/collab-store.js';
import { QuestionBroker } from '../src/core/questions.js';
import { Store, initialState } from '../src/core/store.js';
import type { BelugaClient } from '../src/ipc/client.js';
import { AgentAnswerBody, type ClaudeAnswer } from '../src/protocol.js';
import { type AskedQuestion, SKIPPED_ANSWER, askedText, chosenOf, completeAnswer, optionMark, questionAt, writtenAnswer } from '../src/shared/question-group.js';
import { answerQuestion, answerTyped } from '../src/ui/collab-actions.js';

/** A group of questions: go back, skip one, and what stays in the chat once it's sent. */

const ask = (question: string, options: string[] = [], multiSelect = false): AskedQuestion => ({ question, header: '', options: options.map((label) => ({ label, description: '' })), multiSelect });
const STORE = ask('Which store?', ['Redis', 'Postgres']);
const CHECKS = ask('Which checks?', ['Lint', 'Types', 'Tests'], true);
const NAME = ask('What name?');
const GROUP = [STORE, CHECKS, NAME];

describe('where you are in a group', () => {
  it('starts at the first question with no answer, and goes back no further than the start or ahead past it', () => {
    const picked = { [STORE.question]: 'Redis' };
    expect(questionAt(GROUP, {})).toBe(0);
    expect(questionAt(GROUP, picked)).toBe(1);
    expect(questionAt(GROUP, picked, 0)).toBe(0);
    expect(questionAt(GROUP, picked, -3)).toBe(0);
    expect(questionAt(GROUP, picked, 2)).toBe(1);
  });

  it('stays on the last question once every one has an answer or a skip', () => {
    expect(questionAt(GROUP, { [STORE.question]: 'Redis', [CHECKS.question]: SKIPPED_ANSWER, [NAME.question]: 'Moby' })).toBe(2);
  });

  it('shows the answer you gave: the option, the ticks (picked on the phone too), or your words', () => {
    expect([...chosenOf({ [STORE.question]: 'Redis' }, STORE)]).toEqual(['Redis']);
    expect([...chosenOf({ 'Which checks?#multi': 'Lint\u0000Tests' }, CHECKS)]).toEqual(['Lint', 'Tests']);
    expect([...chosenOf({ [CHECKS.question]: 'Types, Lint' }, CHECKS)]).toEqual(['Types', 'Lint']);
    expect(writtenAnswer({ [CHECKS.question]: 'Types, Lint' }, CHECKS)).toBeUndefined();
    const own = { [CHECKS.question]: 'only the fast ones', 'Which checks?#multi': 'Lint' };
    expect(chosenOf(own, CHECKS).size).toBe(0);
    expect(writtenAnswer(own, CHECKS)).toBe('only the fast ones');
    expect(writtenAnswer({ [NAME.question]: SKIPPED_ANSWER }, NAME)).toBeUndefined();
  });
});

describe('what the agent is told', () => {
  it('says which question was skipped, and keeps the others', () => {
    expect(completeAnswer(GROUP, { [STORE.question]: 'Redis', [CHECKS.question]: SKIPPED_ANSWER, 'Which checks?#multi': 'Lint' }, { [NAME.question]: 'Moby' })).toEqual({
      kind: 'answers',
      answers: { [STORE.question]: 'Redis', [CHECKS.question]: SKIPPED_ANSWER, [NAME.question]: 'Moby' },
    });
  });

  it('counts a question left out or blank as skipped, and all of them as the whole group', () => {
    expect(completeAnswer(GROUP, {}, { [STORE.question]: 'Redis', [NAME.question]: ' ' })).toMatchObject({ answers: { [CHECKS.question]: SKIPPED_ANSWER, [NAME.question]: SKIPPED_ANSWER } });
    expect(completeAnswer(GROUP, { [STORE.question]: SKIPPED_ANSWER }, {})).toEqual({ kind: 'skip' });
  });

  it('sends what you picked last, not what an older screen still holds', () => {
    expect(completeAnswer([STORE], { [STORE.question]: 'Postgres' }, { [STORE.question]: 'Redis' })).toEqual({ kind: 'answers', answers: { [STORE.question]: 'Postgres' } });
  });

  it('reads as an ordinary answer to an older Beluga, and to Antigravity', () => {
    const answer = completeAnswer(GROUP, { [STORE.question]: SKIPPED_ANSWER }, { [CHECKS.question]: 'Lint', [NAME.question]: 'Moby' });
    expect(AgentAnswerBody.parse({ kind: 'agent_answer', qid: 'q', answer }).answer).toEqual(answer);
    expect(agyAnswerPrompt({ kind: 'question', questions: GROUP }, answer)).toContain(`- Which store?\n  → ${SKIPPED_ANSWER}`);
  });
});

describe('answering a group on the card', () => {
  /** The card's own calls against a real store and broker, as the daemon runs them. */
  function card(questions: AskedQuestion[]) {
    const store = new Store(initialState('r'));
    const broker = new QuestionBroker({ store, selfId: () => 'me', send: () => true, timeoutMs: () => 60_000, toast: () => undefined });
    const api = {
      questions: {
        pick: (qid: string, question: string, answer: string) => store.dispatch({ type: 'question_pick', qid, question, answer }),
        answer: (qid: string, answer: ClaudeAnswer) => broker.answer(qid, answer),
      },
    };
    const client = { store, api } as unknown as BelugaClient;
    const told = broker.ask('me', 'r1', 'ws:w', { kind: 'question', questions });
    const q = (): PendingQuestion => store.getState().questions[0]!;
    const { qid } = q();
    return {
      told,
      q,
      open: () => store.getState().questions.length > 0,
      pick: (question: string, label: string) => answerQuestion(client, { type: 'answer', qid, pick: 'option', question, label }),
      press: (pick: 'done' | 'skip' | 'skip_one' | 'send', question?: string) => answerQuestion(client, { type: 'answer', qid, pick, ...(question ? { question } : {}) }),
      type: (text: string, at?: number) => answerTyped(client, q(), text, at),
      kept: () => store.getState().log.flatMap((l) => (l.type === 'system' && l.asked ? [l] : [])),
    };
  }

  it('goes back, changes an answer, skips one, and sends only when you say so', async () => {
    const c = card(GROUP);
    c.pick(STORE.question, 'Redis');
    c.press('skip_one', CHECKS.question);
    c.type('Moby');
    expect(c.open()).toBe(true);
    // Back to the first (another option), to the skipped one (ticks answer it), and to your words.
    c.pick(STORE.question, 'Postgres');
    c.pick(CHECKS.question, 'Lint');
    c.pick(CHECKS.question, 'Tests');
    c.type('Orca', 2);
    c.press('send');
    expect(await c.told).toEqual({ kind: 'answers', answers: { [STORE.question]: 'Postgres', [CHECKS.question]: 'Lint, Tests', [NAME.question]: 'Orca' } });
    expect(c.open()).toBe(false);
  });

  it('never sends while a question has neither an answer nor a skip', () => {
    const c = card(GROUP);
    c.pick(STORE.question, 'Redis');
    c.press('send');
    expect(c.open()).toBe(true);
  });

  it('sends a question asked alone with its answer, as before', async () => {
    const c = card([STORE]);
    c.pick(STORE.question, 'Redis');
    expect(await c.told).toEqual({ kind: 'answers', answers: { [STORE.question]: 'Redis' } });
  });

  it('keeps the questions in the chat, each with its answer or skipped', () => {
    const c = card([STORE, NAME]);
    c.press('skip_one', STORE.question);
    c.type('Moby\u0007');
    c.press('send');
    const [line, ...more] = c.kept();
    expect(more).toEqual([]);
    expect(line!.asked).toEqual({ questions: [{ question: STORE.question }, { question: NAME.question, answer: 'Moby' }] });
    expect(line!.text).toBe(askedText(line!.asked!));
  });

  it('keeps a group you skipped whole, every question skipped', async () => {
    const c = card([STORE, NAME]);
    c.pick(STORE.question, 'Redis');
    c.press('skip');
    expect(await c.told).toEqual({ kind: 'skip' });
    expect(c.kept()[0]!.asked).toEqual({ questions: [{ question: STORE.question }, { question: NAME.question }] });
  });
});

describe('an option the agent recommends', () => {
  it('drops the "(Recommended)" mark from the label and says so, in any case', () => {
    expect(optionMark('Block writes only (Recommended)')).toEqual({ label: 'Block writes only', recommended: true });
    expect(optionMark('Use Postgres (recommended)')).toEqual({ label: 'Use Postgres', recommended: true });
    expect(optionMark('Remove the mode')).toEqual({ label: 'Remove the mode', recommended: false });
    // Only a mark at the end counts.
    expect(optionMark('(Recommended) later')).toEqual({ label: '(Recommended) later', recommended: false });
  });
});

describe('when a question was asked', () => {
  it('each way a question reaches this computer stamps when: yours, a posed one and a friend’s', () => {
    const store = new Store(initialState('r'));
    const broker = new QuestionBroker({ store, selfId: () => 'me', send: () => true, timeoutMs: () => 60_000, toast: () => undefined });
    const before = Date.now();
    void broker.ask('me', 'r1', 'ws:w', { kind: 'plan', plan: 'Do it' });
    broker.pose('d1', 'ws:w', { kind: 'plan', plan: 'Decide' }, () => undefined);
    broker.track('r2', 'bob', 'ws:x');
    broker.onQuestion('bob', { requestId: 'r2', qid: 'f1', channel: 'ws:x', question: { kind: 'plan', plan: 'Theirs' } } as never);
    const stamps = store.getState().questions.map((q) => q.askedAt);
    expect(stamps).toHaveLength(3);
    for (const at of stamps) expect(at).toBeGreaterThanOrEqual(before);
  });
});
