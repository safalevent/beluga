import type { ClaudeAnswer, ClaudeQuestion } from '../protocol.js';

/**
 * A group of questions an agent asks at once: where you are in it, what you answered so far (kept
 * until you send the group, so you can go back and change it), and what stays in the chat after.
 * The cards (Mac and phone) and the daemon share it. Pure and browser-safe.
 */

export type AskedQuestion = Extract<ClaudeQuestion, { kind: 'question' }>['questions'][number];
/** What's picked so far, by question text; a multi-select's ticks under `multiKey` (`PendingQuestion.picked`). */
export type Picked = Readonly<Record<string, string>>;

/**
 * The answer to a question you skipped on its own. Words, not a new field: every agent reads an
 * answer as text, and so does an older Beluga at the other end, which would drop a field it doesn't know.
 */
export const SKIPPED_ANSWER = '(Skipped: the user chose not to answer this question. Use your best judgment for it, and say what you assumed.)';

/** The questions of a group you sent, as the chat keeps them: with no `answer`, it was skipped. */
export interface AskedMark {
  readonly questions: ReadonlyArray<{ readonly question: string; readonly header?: string; readonly answer?: string }>;
}

const NOTHING_TICKED = '(none)';
const TICK_SEP = '\u0000';
const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** An option's label without the agent's "(Recommended)" mark at its end, and whether it had one: the card draws the mark as a tag. */
export function optionMark(label: string): { readonly label: string; readonly recommended: boolean } {
  const m = RECOMMENDED.exec(label);
  return m ? { label: label.slice(0, m.index), recommended: true } : { label, recommended: false };
}

/** The question to show: the one you went to (`at`), never past the first with no answer yet; all answered: the last. */
export function questionAt(questions: readonly AskedQuestion[], picked: Picked, at?: number): number {
  const open = questions.findIndex((q) => picked[q.question] === undefined);
  const furthest = open < 0 ? questions.length - 1 : open;
  return at === undefined ? furthest : Math.max(0, Math.min(at, furthest));
}

/** Every question has an answer or was skipped: the group can go. */
export const isSettled = (questions: readonly AskedQuestion[], picked: Picked): boolean => questions.every((q) => picked[q.question] !== undefined);

export const isSkipped = (picked: Picked, question: string): boolean => picked[question] === SKIPPED_ANSWER;

/** Where a multi-select's ticks are kept while you pick. */
export const multiKey = (question: string): string => `${question}#multi`;
export const joinTicks = (ticks: Iterable<string>): string => [...ticks].join(TICK_SEP);
export const ticksAnswer = (ticks: Iterable<string>): string => [...ticks].join(', ') || NOTHING_TICKED;

/** The options that are your answer now (a multi-select's ticks before Done too). */
export function chosenOf(picked: Picked, q: AskedQuestion): ReadonlySet<string> {
  const answer = picked[q.question];
  const labels = new Set(q.options.map((o) => o.label));
  if (!q.multiSelect) return new Set(answer !== undefined && labels.has(answer) ? [answer] : []);
  const ticks = (picked[multiKey(q.question)] ?? '').split(TICK_SEP).filter(Boolean);
  if (answer === undefined || answer === ticksAnswer(ticks)) return new Set(ticks);
  // Picked on the phone, which sends only the answer. Anything else is your own words, or a skip.
  const sent = answer.split(', ');
  return new Set(sent.every((label) => labels.has(label)) ? sent : []);
}

/** Your answer when it's your own words, not options. */
export function writtenAnswer(picked: Picked, q: AskedQuestion): string | undefined {
  const answer = picked[q.question];
  return answer === undefined || answer === SKIPPED_ANSWER || answer === NOTHING_TICKED || chosenOf(picked, q).size ? undefined : answer;
}

/**
 * What the agent gets: every question with its answer, or said to be skipped; all of them skipped
 * is the group skipped. What you picked goes before what a screen sent with it, which may be older.
 */
export function completeAnswer(questions: readonly AskedQuestion[], picked: Picked, sent: Picked): ClaudeAnswer {
  const answers = { ...sent, ...Object.fromEntries(questions.map((q) => [q.question, (picked[q.question] ?? sent[q.question])?.trim() || SKIPPED_ANSWER])) };
  return Object.values(answers).every((answer) => answer === SKIPPED_ANSWER) ? { kind: 'skip' } : { kind: 'answers', answers };
}

export function askedMark(questions: readonly AskedQuestion[], answer: ClaudeAnswer): AskedMark {
  const answers = answer.kind === 'answers' ? answer.answers : {};
  return {
    questions: questions.map((q) => {
      const said = answers[q.question];
      return { question: q.question, ...(q.header ? { header: q.header } : {}), ...(said !== undefined && said !== SKIPPED_ANSWER ? { answer: said } : {}) };
    }),
  };
}

export function askedTitle(m: AskedMark): string {
  const n = m.questions.length;
  const answered = m.questions.filter((q) => q.answer !== undefined).length;
  if (n === 1) return answered ? 'Question answered' : 'Question skipped';
  return !answered ? `${n} questions skipped` : answered === n ? `${n} questions answered` : `${answered} of ${n} questions answered`;
}

/** The kept questions in words, where they're drawn as plain text (the phone, a log, search, an older Mac app). */
export const askedText = (m: AskedMark): string => [askedTitle(m), ...m.questions.map((q) => `**${q.question}**\n\n${q.answer ?? 'Skipped'}`)].join('\n\n');
