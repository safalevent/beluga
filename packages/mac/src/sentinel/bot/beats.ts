import { type Late, type RunSummary, type Sentinel, type Thought, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { dateLocale } from '../../i18n/index.js';
import { clockOf, durationText } from '../sentinel-model.js';
import { firstPersonThen } from '../inside/tell.js';

/**
 * How it got there, as it would tell you (docs/sentinel-bots.md, How I Did It): what woke it, each
 * thing it did and what it looked at for it, and what it did with that. Pure.
 */
export interface Beat {
  readonly key: string;
  /** When it began. */
  readonly at?: number;
  readonly text: string;
  /** Said under it, quiet: how long it took, on what model. */
  readonly note?: string;
  /** The thought itself. */
  readonly thought?: string;
  readonly looked?: readonly string[];
  /** Why it didn't work. */
  readonly why?: string;
  readonly mark: 'woke' | 'did' | 'failed' | 'end';
}

/** "7:00", or "Friday 7:00" when it was another day. */
const wasAt = (late: Late, now: number): string => (new Date(late.at).toDateString() === new Date(now).toDateString() ? clockOf(late.at) : `${new Date(late.at).toLocaleDateString(dateLocale(), { weekday: 'long' })} ${clockOf(late.at)}`);
const HELD: Readonly<Record<Late['why'], string>> = { away: 'the computer was off', held: 'I couldn’t get to it' };
/** That it came later than it was meant to, and why. `whose`: the friend whose computer it is told of. */
export const lateWords = (late: Late, now: number, whose?: string): string => `I meant to look at ${wasAt(late, now)}, but ${whose && late.why === 'away' ? `${whose}’s computer was off` : HELD[late.why]}`;

const small = (text: string): string => (/^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text);

/** What started a run, in its words. */
export function wokeBy(run: RunSummary, item: Pick<Sentinel, 'trigger'>, nameOf: (id: string) => string | undefined): string {
  if (run.trigger.retryOf) return 'My first try didn’t work, so I tried once more';
  if (run.trigger.thought) return 'I thought it was time';
  // On a friend's computer it was them, not you.
  const friend = run.ranBy?.name;
  if (friend && (run.by === 'you' || run.by === 'phone' || run.by === 'claude')) return `${friend} asked me to`;
  if (run.by === 'you') return 'You asked me to';
  if (run.by === 'phone') return 'You asked me to, from your phone';
  if (run.by === 'claude') return 'We talked, and I had a look';
  if (run.trigger.late) return `${lateWords(run.trigger.late, run.startedAt, friend)}${(run.trigger.late.times ?? 1) > 1 ? `, ${run.trigger.late.times} times in all` : ''}. So I did it as soon as I could`;
  if (run.by === 'schedule' && (item.trigger.kind === 'schedule' || item.trigger.kind === 'once')) return `It was time: ${small(scheduleSentence(item.trigger, nameOf))}`;
  return run.trigger.summary || 'Something happened';
}

const END: Readonly<Partial<Record<RunSummary['state'], string>>> = {
  done: 'So I told you',
  failed: 'I couldn’t go on, so I told you',
  'needs-you': 'I’m waiting for your yes',
  skipped: 'There was nothing to do',
  stopped: 'I stopped there',
};

/** `after`: what it thought about the run when it had failed. */
export function howIDidIt(run: RunSummary, item: Pick<Sentinel, 'trigger' | 'steps'>, nameOf: (id: string) => string | undefined, after?: Thought): Beat[] {
  const did = run.steps.flatMap((st, i): Beat[] => {
    if (st.state === 'waiting' || st.state === 'skipped') return [];
    const name = item.steps.find((x) => x.id === st.id)?.name ?? `Step ${i + 1}`;
    const ms = (st.endedAt ?? 0) - (st.startedAt ?? 0);
    // What takes no time, and an agent with no model named, say nothing.
    const note = [st.endedAt !== undefined && ms >= 1000 ? durationText(ms) : undefined, st.ranWith === 'Your agent' ? undefined : st.ranWith?.replace(/^Your /, 'your ')].filter(Boolean).join(' · ');
    const failed = st.state === 'failed';
    return [{ key: st.id, ...(st.startedAt !== undefined ? { at: st.startedAt } : {}), text: firstPersonThen(name, failed), ...(note ? { note } : {}), ...(st.looked?.length ? { looked: st.looked } : {}), ...(st.why && st.state !== 'running' ? { why: st.why.split('\n')[0]! } : {}), mark: failed ? 'failed' : 'did' }];
  });
  // Telling you was a step of its own already.
  const told = run.state === 'done' && item.steps.some((x) => x.kind === 'notify' && run.steps.some((st) => st.id === x.id && st.state === 'done'));
  const end = told ? undefined : END[run.state];
  const [, looked, came] = after ? howIThought(after) : [];
  return [
    { key: 'woke', at: run.startedAt, text: wokeBy(run, item, nameOf), ...(run.trigger.thought ? { thought: run.trigger.thought } : {}), mark: 'woke' },
    ...did,
    ...(looked && came ? [{ ...looked, at: run.endedAt ?? run.startedAt, text: 'I looked into it' }, came] : end ? [{ key: 'end', ...(run.endedAt !== undefined ? { at: run.endedAt } : {}), text: end, mark: 'end' as const }] : []),
  ];
}

const CAME: Readonly<Record<Thought['did'], string>> = {
  nothing: 'Nothing you need to hear, so I kept it to myself',
  tell: 'So I told you',
  ask: 'So I asked you',
  run: 'So I did my job',
  mend: 'So I changed something about myself',
  failed: 'I couldn’t finish this one',
};

export function howIThought(t: Thought): Beat[] {
  const began = t.at - (t.ms ?? 0);
  return [
    { key: 'woke', at: began, text: t.about, ...(t.late ? { note: lateWords(t.late, began) } : {}), mark: 'woke' },
    { key: 'looked', text: t.looked?.length ? 'I had a look around' : 'I went over what I know', ...(t.ms ? { note: durationText(t.ms) } : {}), ...(t.looked?.length ? { looked: t.looked } : {}), mark: 'did' },
    { key: 'end', at: t.at, text: CAME[t.did], mark: 'end' },
  ];
}
