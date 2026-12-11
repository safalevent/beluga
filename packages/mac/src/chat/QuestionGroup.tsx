import { memo, useMemo } from 'react';
import type { PendingQuestion } from '@beluga/core/collab-store.js';
import type { LogItem } from '@beluga/core/store.js';
import { isDecisionQid } from '@beluga/core/plans/decisions.js';
import { splitImages } from '@beluga/shared/attachment-links.js';
import { type AskedMark, type AskedQuestion, askedTitle, isSettled, isSkipped, questionAt, writtenAnswer } from '@beluga/shared/question-group.js';
import { Icon } from '../components/Icon.js';
import { Button, IconButton, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useUi } from '../lib/beluga.js';
import { ImageGrid } from './ChatImages.js';
import { Markdown } from './Markdown.js';
import a from './attention.module.css';
import b from './plan-block.module.css';
import s from './question-group.module.css';

/**
 * What both question cards share (the chat's, Attention.tsx, and a plan's, plans/PlanAsk.tsx): going
 * back and on in a group, the answer you gave in your own words, Skip, and sending the group. And
 * the questions as the chat keeps them once sent.
 */

/** Your own answer to a question you went back to (its words, as sent: `detail`), back in the chat's box to change (Composer.tsx). */
export const EDIT_ANSWER_EVENT = 'beluga:edit-answer';

const questionsOf = (q: PendingQuestion): readonly AskedQuestion[] => (q.question.kind === 'question' ? q.question.questions : []);

/** The question of this card you went back to (undefined: wherever the group stands). */
export const useAskAt = (qid: string | undefined): number | undefined => useUi((u) => (u.askAt?.qid === qid ? u.askAt?.at : undefined));

/** The card's head, after its title: ‹ 2 of 3 ›, Skip, and for a group Skip all. */
export function QuestionHeadActions({ q, at }: { q: PendingQuestion; at: number | undefined }) {
  const actions = useActions();
  const questions = questionsOf(q);
  const group = questions.length > 1;
  const index = questionAt(questions, q.picked, at);
  const furthest = questionAt(questions, q.picked);
  const go = (to: number): void => actions.run({ type: 'question_at', qid: q.qid, ...(to < furthest ? { at: to } : {}) });
  return (
    <>
      {group ? (
        <span className={s.nav} role="group" aria-label="Questions">
          <IconButton size="small" icon="back" label="Previous question" disabled={index === 0} onClick={() => go(index - 1)} />
          <span className={a.more}>
            {index + 1} of {questions.length}
          </span>
          <IconButton size="small" icon="forward" label="Next question" disabled={index === furthest} onClick={() => go(index + 1)} />
        </span>
      ) : null}
      {/* A decision of yours in a plan waits until you answer it (core/plans/decisions.ts). */}
      {isDecisionQid(q.qid) ? null : (
        <>
          {group && !isSkipped(q.picked, questions[index]!.question) ? (
            <Button size="small" variant="quiet" onClick={() => actions.run({ type: 'answer', qid: q.qid, pick: 'skip_one', question: questions[index]!.question })}>
              Skip
            </Button>
          ) : null}
          <Button size="small" variant="quiet" onClick={() => actions.run({ type: 'answer', qid: q.qid, pick: 'skip' })}>
            {group ? 'Skip all' : 'Skip'}
          </Button>
        </>
      )}
    </>
  );
}

/** Your answer to a question you went back to, when no option shows it: your own words and images (Edit puts them back in the box), or that you skipped it. */
export function GivenAnswer({ q, question, onEdit }: { q: PendingQuestion; question: AskedQuestion; onEdit: (answer: string) => void }) {
  if (isSkipped(q.picked, question.question)) return <div className={s.skipped}>You skipped this one. Answer it here if you change your mind.</div>;
  const own = writtenAnswer(q.picked, question);
  if (own === undefined) return null;
  return (
    <div className={s.given} data-testid="given-answer">
      <div className={s.givenText}>
        <AnswerText text={own} />
      </div>
      <Button size="small" variant="quiet" icon="pencil" onClick={() => onEdit(own)}>
        Edit
      </Button>
    </div>
  );
}

/** Every question of a group has an answer or was skipped: send them. */
export function SendGroup({ q }: { q: PendingQuestion }) {
  const actions = useActions();
  const questions = questionsOf(q);
  if (questions.length < 2 || !isSettled(questions, q.picked)) return null;
  const skipped = questions.filter((x) => isSkipped(q.picked, x.question)).length;
  return (
    <div className={a.actions}>
      <Button size="small" variant="primary" icon="send" onClick={() => actions.run({ type: 'answer', qid: q.qid, pick: 'send' })}>
        Send answers
      </Button>
      <span className={a.hint}>{skipped ? `${questions.length - skipped} answered, ${skipped} skipped.` : 'All answered.'} Go back to change one.</span>
    </div>
  );
}

export type AskedItem = Extract<LogItem, { type: 'system' }> & { readonly asked: AskedMark };
export const isAskedItem = (l: LogItem): l is AskedItem => l.type === 'system' && Boolean(l.asked);

/** Questions you answered (or skipped), as the chat keeps them: to read, not to change. */
export const AnsweredQuestions = memo(function AnsweredQuestions({ item }: { item: AskedItem }) {
  const title = askedTitle(item.asked);
  return (
    <section className={b.block} data-asked-block="" aria-label={title}>
      <div className={b.card}>
        <header className={b.head}>
          <Icon name="claude" size={13} className={b.mark} />
          <span className={b.title}>{title}</span>
        </header>
        <ol className={s.list}>
          {item.asked.questions.map((x, i) => (
            <li key={i} className={cx(s.asked, 'selectable')}>
              <div className={s.askedQuestion}>
                <Markdown text={x.question} />
              </div>
              {x.answer === undefined ? <span className={s.skippedMark}>Skipped</span> : <AnswerText text={x.answer} />}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
});

/** An answer's words, and the images sent with it as pictures. */
function AnswerText({ text }: { text: string }) {
  const shown = useMemo(() => splitImages(text), [text]);
  return (
    <>
      {shown.text ? <Markdown text={shown.text} localImages typed /> : null}
      <ImageGrid images={shown.images} />
    </>
  );
}
