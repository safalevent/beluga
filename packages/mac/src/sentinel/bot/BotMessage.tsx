import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { LogItem } from '@beluga/core/store.js';
import { botOf, sentinelOfBotChannel } from '@beluga/core/sentinel/bot.js';
import { type RunSummary, type Sentinel, type Thought, firstLine } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { Button, IconButton } from '../../components/ui.js';
import { Markdown } from '../../chat/Markdown.js';
import { useApp } from '../../lib/beluga.js';
import { durationText } from '../sentinel-model.js';
import { useSentinelActions } from '../use-sentinel.js';
import { CoveredMark } from '../CoveredMark.js';
import { RanBy } from '../friend/FriendTag.js';
import { CreatureFace, coatStyle } from './Creature.js';
import { Cta, Ctas } from './Ctas.js';
import { Found } from './Found.js';
import { MadeFiles } from '../files/FileCard.js';
import { splitSaid } from './glance.js';
import { HowIDidIt, HowIThought } from './How.js';
import c from '../../chat/chat.module.css';
import s from './bot.module.css';

/**
 * What a sentinel wrote in its own chat by itself (core/sentinel/bot-voice.ts): hello, what a run
 * found (with the run one click away, and Merge when it waits for you), or a question with its
 * answers as buttons.
 */
type Said = Extract<LogItem, { type: 'chat' }>;

const time = (ts: number): string => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const date = (ts: number): string => (new Date(ts).toDateString() === new Date().toDateString() ? time(ts) : new Date(ts).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }));
const day = (ts: number): string => (new Date(ts).toDateString() === new Date().toDateString() ? time(ts) : `${new Date(ts).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time(ts)}`);

/** Its newest report in this chat: that one is open, those before it are a line each. Read from the end, where it is. */
const newestReport = (log: readonly LogItem[], channel: string): string | undefined => {
  for (let i = log.length - 1; i >= 0; i--) {
    const l = log[i]!;
    if (l.type === 'chat' && l.channel === channel && l.bot?.kind === 'run') return l.id;
  }
  return undefined;
};

/** What it said, its point first and large, the rest under it. A report that is all one block stays as it is written. */
const headed = (text: string): { readonly head?: string; readonly rest: string } => {
  const [first = '', ...more] = text.trim().split('\n');
  return /^([-*>|`#]|\d+[.)]\s)/.test(first) || first.length > HEAD_MOST ? { rest: text } : { head: first, rest: more.join('\n').trim() };
};
const HEAD_MOST = 130;

export const BotMessage = memo(function BotMessage({ item }: { item: Said }) {
  const sentinel = useApp((st) => sentinelOfBotChannel(st.sentinel.items, item.channel));
  const thought = useApp((st) => (item.bot?.thoughtId ? st.sentinel.chats?.chats.find((x) => x.channel === item.channel)?.mind?.thoughts.find((t) => t.id === item.bot!.thoughtId) : undefined));
  const [why, setWhy] = useState(false);
  const run = useApp((st) => (item.bot?.runId ? st.sentinel.runs.find((r) => r.id === item.bot!.runId) : undefined));
  const report = item.bot?.kind === 'run';
  // Its hello too, once it has something to show for itself.
  const past = useApp((st) => ((report || item.bot?.kind === 'hello') && item.channel !== undefined ? newestReport(st.log, item.channel) : undefined));
  const older = past !== undefined && past !== item.id;
  const [opened, setOpened] = useState(false);
  if (!sentinel) return null;
  const me = botOf(sentinel);
  const asks = item.bot?.kind === 'ask' ? splitSaid(item.text) : undefined;
  const mended = item.bot?.mended !== undefined;
  const said = asks ? { head: asks.main, rest: '' } : mended ? ((w) => ({ head: w.main, rest: w.rest ?? '' }))(splitSaid(item.text)) : report || item.bot?.thoughtId ? headed(item.text) : { rest: item.text };
  if (older && !opened && run?.state !== 'needs-you') {
    return (
      <div className={`${c.message} ${s.past}`} data-bot-message="run" data-older="">
        <div className={c.gutter} />
        <button type="button" className={s.older} aria-expanded={false} onClick={() => setOpened(true)}>
          <i data-tone={run?.state === 'failed' ? 'error' : undefined} style={coatStyle(me.tint, false)} aria-hidden="true" />
          <span>{plainLine(said.head ?? splitSaid(item.text).first ?? item.text)}</span>
          <time title={day(item.ts)}>{date(item.ts)}</time>
          <Icon name="chevronRight" size={10} />
        </button>
      </div>
    );
  }
  const mood = item.bot?.kind === 'ask' ? 'asking' : run?.state === 'failed' ? 'sorry' : run?.state === 'needs-you' ? 'asking' : 'idle';
  return (
    <div className={`${c.message} ${c.agent}`} data-bot-message={item.bot?.kind}>
      <div className={c.gutter}>
        <span className={s.face}>
          <CreatureFace bot={me} mood={mood} size={30} />
        </span>
      </div>
      <div className={c.body}>
        <div className={c.meta}>
          <span className={c.author}>{me.name}</span>
          <span className={c.time}>{day(item.ts)}</span>
          <CoveredMark run={run} />
          <RanBy run={run} />
          {older ? <IconButton size="small" icon="chevronUp" label="Fold It Away" onClick={() => setOpened(false)} /> : null}
        </div>
        {item.bot?.thought ? <ThoughtLine text={item.bot.thought} {...(thought ? { open: why, onOpen: () => setWhy(!why) } : {})} /> : null}
        {thought && why && !run ? <HowIThought thought={thought} when={day(item.ts)} /> : null}
        {asks?.rest ? <Markdown text={asks.rest} tasks /> : null}
        {said.head ? (
          <div className={s.point}>
            <Markdown text={said.head} tasks />
          </div>
        ) : null}
        {said.rest ? (
          <Folded>
            <Markdown text={said.rest} tasks />
          </Folded>
        ) : null}
        {report || item.bot?.metric ? <Found item={sentinel} {...(item.bot?.runId ? { runId: item.bot.runId } : {})} {...(item.bot?.metric ? { metric: item.bot.metric } : {})} /> : null}
        <MadeFiles item={sentinel} made={item.bot?.made ?? (report ? run?.made : undefined)} stamp={item.ts} />
        {item.bot?.kind === 'ask' ? (
          <div className={s.taps}>
            <Answers sentinel={sentinel} askId={item.bot.askId} />
          </div>
        ) : null}
        {item.bot?.mended ? <PutBack item={sentinel} mended={item.bot.mended} at={item.ts} /> : null}
        {run && (report || item.bot?.thoughtId) ? <RunFoot item={sentinel} run={run} when={day(item.ts)} after={thought} open={why} onOpen={setWhy} /> : null}
      </div>
    </div>
  );
});

const plainLine = (text: string): string => firstLine(text, 200).replace(/[*_`]+/g, '');

/** Under a change it made to itself: the way back, until you or it changed something since. */
function PutBack({ item, mended, at }: { item: Sentinel; mended: string; at: number }) {
  const a = useSentinelActions();
  const [back, setBack] = useState(false);
  // Changed again since (that includes this): what to undo is no longer the last thing.
  if (back || item.updatedAt > at) return null;
  return (
    <div className={s.taps} data-mended={mended}>
      <Button size="regular" icon="undo" onClick={() => void a.act(() => a.api.putBack(item.id), 'It is as it was').then((was) => setBack(was !== undefined))}>
        Put It Back
      </Button>
    </div>
  );
}

/** Why it says this now: the thought that led to it, small, over its words. `onOpen`: how it got to it is a click away. */
export function ThoughtLine({ text, open, onOpen }: { text: string; open?: boolean; onOpen?: () => void }) {
  return (
    <p className={s.thought}>
      <i aria-hidden="true" />
      {onOpen ? (
        <button type="button" aria-expanded={open} title={open ? 'Fold it away' : 'How I got there'} onClick={onOpen}>
          {text}
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={9} />
        </button>
      ) : (
        text
      )}
    </p>
  );
}

/** A long report shows its first lines, the rest a click away. */
function Folded({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 24);
  }, [children, open]);
  return (
    <>
      <div ref={box} className={s.said} data-folded={!open || undefined}>
        {children}
      </div>
      {long || open ? (
        <button type="button" className={s.link} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show Less' : 'Show All of It'}
        </button>
      ) : null}
    </>
  );
}

function RunFoot({ item, run, when, after, open, onOpen }: { item: Sentinel; run: RunSummary; when: string; after: Thought | undefined; open: boolean; onOpen: (open: boolean) => void }) {
  const a = useSentinelActions();
  const took = run.endedAt ? durationText(run.endedAt - run.startedAt) : undefined;
  return (
    <>
      {run.state === 'needs-you' ? (
        <div className={s.taps}>
          <Ctas>
            <Cta main tone="merge" icon="merge" onTap={() => void a.act(() => a.api.decide(run.id, 'merge'), run.pr ? `Merged #${run.pr.number}` : 'Merged')}>
              Merge
            </Cta>
            <Cta onTap={() => void a.act(() => a.api.decide(run.id, 'skip'), run.pr ? `#${run.pr.number} stays open` : 'Not now')}>Not Now</Cta>
          </Ctas>
        </div>
      ) : null}
      <div className={s.foot}>
        <button type="button" className={s.link} aria-expanded={open} onClick={() => onOpen(!open)}>
          {run.state === 'failed' ? 'What Happened' : 'How I Did It'}
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} />
        </button>
        {took ? <span>{took}</span> : null}
        {run.pr ? <span>#{run.pr.number}</span> : null}
        {run.tasks.length ? <span>{run.tasks.length === 1 ? '1 task' : `${run.tasks.length} tasks`}</span> : null}
      </div>
      {open ? <HowIDidIt item={item} run={run} when={when} after={after} /> : null}
    </>
  );
}

/** The answers, while the question is open; once it is, nothing (what you said is the next message). */
export function Answers({ sentinel, askId, size = 'large' }: { sentinel: Sentinel; askId: string | undefined; size?: 'large' | 'slim' | 'small' }) {
  const a = useSentinelActions();
  const [sent, setSent] = useState(false);
  const ask = useApp((st) => st.sentinel.chats?.chats.find((x) => x.sentinelId === sentinel.id)?.ask);
  if (!ask || ask.id !== askId) return null;
  const answer = (choice: string): void => {
    setSent(true);
    void a.act(() => a.api.answer(sentinel.id, ask.id, choice)).finally(() => setSent(false));
  };
  if (size !== 'small')
    return (
      <Ctas label={ask.text} slim={size === 'slim'}>
        {ask.choices.map((choice, i) => (
          <Cta key={choice} main={i === 0} disabled={sent} onTap={() => answer(choice)}>
            {choice}
          </Cta>
        ))}
      </Ctas>
    );
  return (
    <div className={s.answers} role="group" aria-label={ask.text}>
      {ask.choices.map((choice) => (
        <Button key={choice} size="small" disabled={sent} onClick={(e: React.MouseEvent) => (e.stopPropagation(), answer(choice))}>
          {choice}
        </Button>
      ))}
    </div>
  );
}
