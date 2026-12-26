import type { RunSummary, Sentinel, Step } from '@beluga/core/sentinel/model.js';

/**
 * What a sentinel's own page says, worked out from the sentinel (docs/sentinel-bots.md): its steps in
 * the first person, and its last weeks as days. Pure.
 */

const DEED =
  /^(re)?(ad|ask|answer|build|call|check|clean|close|collect|compare|copy|count|create|delete|do|draft|fetch|file|find|fix|follow|gather|get|go|keep|list|log|look|make|measure|merge|message|move|notify|note|open|pick|post|pull|push|put|read|remind|remove|reply|report|review|run|save|say|scan|search|see|send|set|show|sort|start|stop|sum|summarize|take|tell|test|tidy|triage|try|turn|update|use|visit|wait|wake|watch|write)$/i;
const PAST: Readonly<Record<string, string>> = {
  read: 'read', build: 'built', do: 'did', find: 'found', get: 'got', go: 'went', keep: 'kept', make: 'made', put: 'put', run: 'ran', say: 'said', see: 'saw', send: 'sent', set: 'set',
  take: 'took', tell: 'told', wake: 'woke', write: 'wrote', stop: 'stopped', scan: 'scanned', log: 'logged', sum: 'summed',
};
const pastOf = (deed: string): string => PAST[deed] ?? (/e$/.test(deed) ? `${deed}d` : /[^aeiou]y$/.test(deed) ? `${deed.slice(0, -1)}ied` : `${deed}ed`);

/** A step's name as words between the two of you, its deed first; none: a name that is a thing ("Daily report"). */
function deedOf(name: string): { readonly words: string; readonly deed?: string } {
  const words = name
    .trim()
    .replace(/\bme\b/g, 'you')
    .replace(/\bmy\b/g, 'your')
    .replace(/[.。]+$/, '');
  const first = words.split(' ')[0]!;
  if (!DEED.test(first)) return { words };
  return { words: words.charAt(0).toLowerCase() + words.slice(1), deed: first.toLowerCase() };
}

/** "Read what changed" as it would say it: "I read what changed"; "Tell me" → "I tell you". */
export function firstPerson(name: string): string {
  const { words, deed } = deedOf(name);
  return !words ? 'I do something' : deed ? `I ${words}` : `I do “${words}”`;
}

/** The same once it did it: "Count signups" → "I counted signups". `failed`: it only tried. */
export function firstPersonThen(name: string, failed = false): string {
  const { words, deed } = deedOf(name);
  if (!words) return failed ? 'I got stuck' : 'I did something';
  if (!deed) return failed ? `I got stuck at “${words}”` : `I did “${words}”`;
  return failed ? `I tried to ${words}` : `I ${pastOf(deed)}${words.slice(deed.length)}`;
}

/** What a step is about, in one short line under it; none: its name says it all. */
export function aboutStep(step: Step): string | undefined {
  switch (step.kind) {
    case 'claude':
      return step.where === 'worktree' ? 'In a copy of the project, so nothing of yours changes until you say so' : undefined;
    case 'notify':
      return step.phone ? 'On this computer and on your phone' : 'In our chat, and a notification';
    case 'pr':
      return 'You see every change before it is in';
    case 'merge':
      return step.require.approval ? 'Once the checks pass and you say yes' : 'By myself, once the checks pass';
    case 'measure':
      return step.metrics.map((m) => m.label || m.name).join(', ') || undefined;
    case 'http':
      return hostOf(step.url);
    default:
      return undefined;
  }
}
const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
};

export type DayMood = 'none' | 'good' | 'bad' | 'mixed' | 'waits';
export interface Day {
  /** Midnight, here. */
  readonly at: number;
  readonly mood: DayMood;
  /** Its runs, newest first. */
  readonly runs: readonly RunSummary[];
  /** After today: nothing yet. */
  readonly ahead?: true;
}

const startOfDay = (ts: number): number => new Date(ts).setHours(0, 0, 0, 0);
const plusDays = (ts: number, n: number): number => {
  const d = new Date(ts);
  d.setDate(d.getDate() + n);
  return d.getTime();
};

/** The last `weeks` weeks as whole weeks from Monday, today's among them. */
export function daysOf(runs: readonly RunSummary[], now: number, weeks = 4): Day[] {
  const today = startOfDay(now);
  const weekday = (new Date(today).getDay() + 6) % 7;
  const first = plusDays(today, -weekday - 7 * (weeks - 1));
  const by = new Map<number, RunSummary[]>();
  for (const r of runs) {
    const day = startOfDay(r.startedAt);
    by.set(day, [...(by.get(day) ?? []), r]);
  }
  return Array.from({ length: weeks * 7 }, (_, i): Day => {
    const at = plusDays(first, i);
    const mine = [...(by.get(startOfDay(at)) ?? [])].sort((a, b) => b.startedAt - a.startedAt);
    return { at, runs: mine, mood: moodOfDay(mine), ...(at > today ? { ahead: true as const } : {}) };
  });
}

function moodOfDay(runs: readonly RunSummary[]): DayMood {
  if (!runs.length) return 'none';
  if (runs.some((r) => r.state === 'needs-you')) return 'waits';
  const bad = runs.filter((r) => r.state === 'failed').length;
  return !bad ? 'good' : bad === runs.length ? 'bad' : 'mixed';
}

/** How it has been, in one sentence. */
export function howItWent(runs: readonly RunSummary[]): string {
  const ended = runs.filter((r) => r.state === 'done' || r.state === 'failed');
  if (!ended.length) return 'I haven’t run yet.';
  const good = ended.filter((r) => r.state === 'done').length;
  if (good === ended.length) return ended.length === 1 ? 'My one run went well.' : `All of my last ${ended.length} runs went well.`;
  if (!good) return ended.length === 1 ? 'My one run didn’t work.' : `None of my last ${ended.length} runs worked.`;
  return `${good} of my last ${ended.length} runs went well.`;
}

/** What people ask to change, by what it does: each is the start of a sentence to finish. */
export function changesFor(item: Pick<Sentinel, 'trigger' | 'steps' | 'notify'>): string[] {
  const t = item.trigger;
  return [
    t.kind === 'schedule' || t.kind === 'once' ? 'Do it at ' : 'Also do it every ',
    ...(item.steps.some((s) => s.kind === 'claude') ? ['Look at one more thing: '] : []),
    ...(item.notify === 'phone' || item.notify === 'both' ? ['Only tell me when '] : ['Tell me on my phone too']),
  ];
}
