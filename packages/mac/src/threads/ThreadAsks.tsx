import { type ReactNode, useState } from 'react';
import type { PendingQuestion } from '@beluga/core/collab-store.js';
import { type ThreadAsk, threadAsksOf } from '@beluga/core/triage/facts.js';
import { span } from '@beluga/shared/clock.js';
import { answerTyped } from '@beluga/ui/collab-actions.js';
import { AskGate } from '../chat/AskGate.js';
import { ApprovalCard } from '../chat/Attention.js';
import { Markdown } from '../chat/Markdown.js';
import { Icon } from '../components/Icon.js';
import { Button, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { useClock } from '../lib/window-active.js';
import { sameDeep } from '../lib/stable.js';
import { PlanAsk } from '../plans/PlanAsk.js';
import a from '../chat/attention.module.css';
import p from '../plans/plan-ask.module.css';
import s from './thread-asks.module.css';

/** The age on a card changes by the minute; below one it says "now". */
const AGE_TICK = 30_000;
const MINUTE = 60_000;

/**
 * In a chat, above its box: what the threads under it wait for you on (core/triage/facts.ts ›
 * threadAsksOf), one card each, oldest first. Each card says which thread asks and answers it right
 * here, through the same calls as the thread's own chat. The card goes once the thread has its answer.
 * The chat muted, or the card off in Settings: a chip in their place (chat/AskGate.tsx).
 */
export function ThreadAsks({ wsId }: { wsId: string }) {
  const asks = useApp((st) => threadAsksOf(st, wsId), sameDeep);
  if (!asks.length) return null;
  return (
    <div className={a.stack} data-testid="thread-asks">
      <AskGate channel={`ws:${wsId}`} waiting={asks.length} from="in threads">
        {(button) => asks.map((ask) => <ThreadAskCard key={ask.id} ask={ask} button={button} />)}
      </AskGate>
    </div>
  );
}

function ThreadAskCard({ ask, button }: { ask: ThreadAsk; button: ReactNode }) {
  const q = useApp((st) => (ask.kind === 'approval' ? undefined : st.questions.find((x) => x.qid === ask.id)));
  const approval = useApp((st) => (ask.kind === 'approval' ? st.approvals.find((x) => x.id === ask.id) : undefined));
  const lead = <From ask={ask} button={button} />;
  if (ask.kind === 'approval') return approval ? <ApprovalCard approvals={[approval]} lead={lead} /> : null;
  if (!q) return null;
  if (q.question.kind === 'plan') return <ThreadPlan q={q} lead={lead} />;
  return <PlanAsk q={q} lead={lead} className={cx(a.urgent, s.card)} />;
}

/**
 * The card's first line: a thread needs you, which one, how long it waits, and the way to it. A
 * worktree made by hand in the chat's folder is the chat's too (core/threads/holder.ts): it says worktree.
 */
function From({ ask, button }: { ask: ThreadAsk; button: ReactNode }) {
  const actions = useActions();
  const place = useApp((st) => {
    const ws = st.projects.flatMap((x) => x.workspaces).find((w) => `ws:${w.id}` === ask.channel);
    return { title: ws?.name ?? 'A thread', thread: Boolean(ws?.thread) || !ws };
  }, sameDeep);
  const { title } = place;
  const now = useClock(ask.at !== undefined, AGE_TICK);
  const age = ask.at === undefined ? undefined : now - ask.at < MINUTE ? 'now' : span(now - ask.at);
  return (
    <div className={s.from}>
      <Icon name="hand" size={12} className={s.hand} />
      <span className={s.lead}>{place.thread ? 'A thread needs you' : 'A worktree needs you'}</span>
      <span className={s.title} title={title}>
        {title}
      </span>
      {age ? <span className={s.age}>{age}</span> : null}
      <button type="button" className={s.open} onClick={() => actions.run({ type: 'open_ws', id: ask.channel.slice(3) })}>
        {place.thread ? 'Open thread' : 'Open worktree'}
        <Icon name="chevronRight" size={10} />
      </button>
      {button}
    </div>
  );
}

/** A thread's plan: the plan, Approve, and Ask for Changes with what to change (the thread's own chat sends the same). */
function ThreadPlan({ q, lead }: { q: PendingQuestion; lead: ReactNode }) {
  const actions = useActions();
  const { client } = useBeluga();
  const [asking, setAsking] = useState(false);
  const [words, setWords] = useState('');
  if (q.question.kind !== 'plan') return null;
  const send = (): void => {
    const text = words.trim();
    if (!text) return;
    answerTyped(client, q, text);
    setWords('');
  };
  return (
    <div className={cx(a.card, a.urgent, s.card)} role="group" aria-label="Approve the plan?" data-testid="thread-plan">
      {lead}
      <div className={a.head}>
        <Icon name="wand" size={13} className={a.claude} />
        <span className={a.title}>Approve the plan?</span>
      </div>
      <div className={cx(a.plan, 'selectable')} role="region" aria-label="The plan">
        <Markdown text={q.question.plan} />
      </div>
      {asking ? (
        <form
          className={p.own}
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <div className={p.ownWrap}>
            <textarea
              autoFocus
              rows={1}
              className={cx(p.ownInput, 'selectable')}
              value={words}
              placeholder="What to change…"
              aria-label="What to change in the plan"
              onChange={(e) => setWords(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setAsking(false);
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                send();
              }}
            />
          </div>
          <Button size="small" variant="primary" type="submit" disabled={!words.trim()}>
            Send
          </Button>
          <Button size="small" variant="quiet" onClick={() => setAsking(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <div className={a.actions}>
          <Button size="small" variant="primary" onClick={() => actions.run({ type: 'answer', qid: q.qid, pick: 'approve' })}>
            Approve
          </Button>
          <Button size="small" onClick={() => setAsking(true)}>
            Ask for Changes…
          </Button>
        </div>
      )}
    </div>
  );
}
