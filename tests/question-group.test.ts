import { describe, expect, it } from 'vitest';
import { agyAnswerPrompt } from '../src/agent/runtime/antigravity/questions.js';
import type { PendingQuestion } from '../src/core/collab-store.js';
import { QuestionBroker } from '../src/core/questions.js';
import { Store, initialState } from '../src/core/store.js';
import type { BelugaClient } from '../src/ipc/client.js';
import { AgentAnswerBody, type ClaudeAnswer } from '../src/protocol.js';
import {
  type AskedQuestion,
  SKIPPED_ANSWER,
  completeAnswer,
  questionAt,
} from '../src/shared/question-group.js';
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
});

