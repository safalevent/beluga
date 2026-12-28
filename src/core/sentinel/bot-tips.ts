import type { Notice } from './bot-notice.js';
import { worthSaying } from './bot.js';
import type { BotAsk, RunSummary, Sentinel } from './model.js';

/**
 * How a sentinel helps you get more from it (docs/sentinel-bots.md, It shows you what it can do): it
 * asks once where to tell you, and after a few good runs it offers one thing more that fits its job.
 * Beluga has the words ready, so asking costs no agent. Pure.
 */

/** Noticed under this name: you were asked where it tells you, or said so yourself. */
export const REACH = 'reach';
const TIP = 'tip:';
/** Noticed once and for good: never let go of to make room for others (chat.ts). */
export const keptForGood = (key: string): boolean => key === REACH || key.startsWith(TIP);

export const REACH_PHONE = 'On My Phone Too';
export const REACH_PAIR = 'Set Up My Phone';
const REACH_HERE = 'That’s Fine';
const REACH_MATTERS = 'Only When It Matters';
export const NOT_NOW = 'Not Now';

/** Beluga's own question about how it helps you: something that matters takes its place. */
export const givesWay = (ask: BotAsk | undefined): boolean => ask?.offer === 'reach' || ask?.tip === true;

/** What its agent is asked when you want to hear less. */
export const ONLY_MATTERS = 'From now on, tell me only when something needs me or really changed. Change yourself so that a run with nothing that matters says nothing.';

/** Tips turned down, in the whole pod, after which nobody offers one again. */
const TIPS_NO = 2;
/** From one tip to the next, whoever gives it. */
const TIPS_APART = 3 * 86_400_000;
/** It has shown what it does before it offers more. */
const GOOD_RUNS = 2;
/** With more than this unopened (what it just said is one of them), one more isn't read either. */
const UNOPENED = 3;

/** The tips given so far in the whole pod: when the last was, and how many you turned down. */
export interface Tips {
  readonly at: number;
  readonly no: number;
}

const onPhone = (s: Pick<Sentinel, 'notify' | 'steps'>): boolean => s.notify === 'phone' || s.notify === 'both' || s.steps.some((st) => st.kind === 'notify' && st.phone);
const onlyWakes = (s: Pick<Sentinel, 'steps'>): boolean => s.steps.every((st) => st.kind === 'chat');

/** Where it should tell you, asked when you first turn it on; undefined: it was said, or needs no asking. */
export function reachQuestion(s: Pick<Sentinel, 'notify' | 'steps' | 'trigger' | 'bot'>, phone: boolean): Pick<Notice, 'text' | 'offer' | 'ways'> | undefined {
  // One that only keeps a number has its tile for that.
  if (!worthSaying(s, { state: 'done', by: s.trigger.kind === 'schedule' || s.trigger.kind === 'once' ? 'schedule' : 'event' })) return undefined;
  // Set by hand already, or it has nothing of its own to tell.
  if (s.notify !== 'mac' || onPhone(s) || s.bot?.voice || s.bot?.visits !== undefined || onlyWakes(s)) return undefined;
  return {
    text: 'I’m awake. I’ll tell you here, and with a notification on your computer.',
    offer: phone ? 'On your phone too?' : 'Do you want it on your phone too?',
    ways: [{ label: phone ? REACH_PHONE : REACH_PAIR }, { label: REACH_HERE }, ...(s.steps.some((st) => st.kind === 'claude') ? [{ label: REACH_MATTERS, ask: ONLY_MATTERS }] : [])],
  };
}

export interface TipInput {
  readonly sentinel: Pick<Sentinel, 'notify' | 'steps' | 'projectId'>;
  /** Newest first. */
  readonly runs: readonly RunSummary[];
  /** What this one said by itself, by name. */
  readonly said: Readonly<Record<string, number>>;
  readonly tips: Tips | undefined;
  readonly phone: boolean;
  readonly unopened: number;
  readonly now: number;
}

/** One thing more it could do for you, when it is time for that; each is offered once. */
export function tipOf(i: TipInput): Notice | undefined {
  if ((i.tips?.no ?? 0) >= TIPS_NO || (i.tips && i.now - i.tips.at < TIPS_APART)) return undefined;
  if (i.unopened > UNOPENED || i.runs[0]?.state !== 'done' || i.runs.filter((r) => r.state === 'done').length < GOOD_RUNS) return undefined;
  const { steps } = i.sentinel;
  const thinks = steps.flatMap((st) => (st.kind === 'claude' ? [st.prompt] : []));
  const tip = (name: string, text: string, offer: string, way: Notice['ways'][number]): Notice => ({ key: `${TIP}${name}`, quietFor: Infinity, text, offer, ways: [way, { label: NOT_NOW }] });
  const all = [
    i.phone && i.said[REACH] === undefined && !onPhone(i.sentinel) && !onlyWakes(i.sentinel) && tip('phone', 'I can tell you on your phone too, for when you’re away.', 'Do you want that?', { label: REACH_PHONE }),
    thinks.length > 0 &&
      !thinks.some((p) => /task/i.test(p)) &&
      tip('task', 'When I find something to do, I can put it on your board as a task.', 'Do you want that?', {
        label: 'Yes, Make Tasks',
        ask: 'From now on, when you find something that should be done, make one task for it on my board, and never the same one twice. Change yourself for that, and tell me in one line what is different now.',
      }),
    i.sentinel.projectId !== undefined &&
      !thinks.length &&
      steps.some((st) => st.kind === 'script') &&
      tip('fix', 'When this goes wrong, I can find out why and get a fix ready for you to look at.', 'Do you want that?', {
        label: 'Yes, Set It Up',
        ask: 'When your job fails, I want the cause found and a fix made as a pull request for me to look at, never merged by itself. Set that up with a whale that runs after you when you fail, unless there is one already. Tell me in one or two lines what it will do, and that I turn it on.',
      }),
  ];
  return all.find((n): n is Notice => n !== false && i.said[n.key] === undefined);
}

/** How to talk about what a whale could do: for every agent that offers one, or a change to one. */
export const GET_WORDS = 'Talk about what they get (“a note each morning before you start”, “a number on your board that goes up when sales do”), never the machinery.';

/** How it reaches the user now, for its agent. `phone`: one is paired (undefined: not known here). */
export function reachWords(s: Pick<Sentinel, 'notify' | 'steps' | 'bot'>): string {
  const ways = [
    'its chat',
    ...(s.notify === 'mac' || s.notify === 'both' || s.steps.some((st) => st.kind === 'notify') ? ['a notification on the computer'] : []),
    ...(onPhone(s) ? ['a notification on the phone'] : []),
    ...((s.bot?.visits ?? s.notify !== 'off') ? ['the corner of Beluga’s window'] : []),
    ...(s.bot?.voice ? ['out loud'] : []),
  ];
  return ways.join(', ');
}

/** Whether a phone gets anything at all, for an agent that is about to promise it. */
export const phoneLines = (phone: boolean | undefined): string[] =>
  phone === undefined
    ? []
    : [
        phone
          ? 'The user’s phone is paired with Beluga, so notifications on the phone reach them.'
          : 'No phone is paired with Beluga: a notification on the phone reaches nobody yet. Never promise one. When they want it, say how to pair their phone first (Settings › Devices › Phone, then Pair a Phone…), and set it for after.',
      ];

/** How an agent sets where the user is told, and that Beluga asks them. */
export const REACH_LINES: readonly string[] = [
  'How a whale reaches the user is theirs to say: notify (the computer, the phone, both or off), comes_by (it swims into the corner of Beluga’s window with its news) and aloud (the computer reads it out). Set them with sentinel_update when they say so. When they said nothing about it, leave them out and don’t ask: Beluga asks them once, when they turn the whale on.',
];
