import { describe, expect, it } from 'vitest';
import { agyAnswerPrompt } from '../src/agent/runtime/antigravity/questions.js';
import { AgentAnswerBody } from '../src/protocol.js';
import { type AskedQuestion, SKIPPED_ANSWER, completeAnswer } from '../src/shared/question-group.js';

/** A group of questions: go back, skip one, and what stays in the chat once it's sent. */

const ask = (question: string, options: string[] = [], multiSelect = false): AskedQuestion => ({ question, header: '', options: options.map((label) => ({ label, description: '' })), multiSelect });
const STORE = ask('Which store?', ['Redis', 'Postgres']);
const CHECKS = ask('Which checks?', ['Lint', 'Types', 'Tests'], true);
const NAME = ask('What name?');
const GROUP = [STORE, CHECKS, NAME];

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
