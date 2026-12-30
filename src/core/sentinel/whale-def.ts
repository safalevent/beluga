import { z } from 'zod';
import { lookOf } from '../../shared/creature.js';
import { BOT_NAME_MAX, botOf } from './bot.js';
import { type Carries, CarriesSchema } from './carry-model.js';
import { BELUGA_OWN, HOME_PATH, LOCAL_FILE, LOCAL_HOST } from './cover.js';
import { mendOf } from './mend.js';
import { ACCESS, ACCESS_INFO, type MeasureStep, STEP_INFO, type Sentinel, type Step, type Trigger, scheduleMinutes, scheduleSentence } from './model.js';
import { cronDaily } from './cron.js';
import { triggerVariables } from './triggers/kinds.js';
import { MANNERS } from './personality.js';
import { LimitsSchema, StepInputSchema, TriggerSchema } from './schema.js';
import { baseName } from './whale-file-model.js';

/**
 * A whale shared with a friend (docs/sentinel-bots.md, Shared with a friend): the part of it that is
 * one for both, how two people's changes become one, and which of them a computer may use before its
 * owner said yes. Everything here is pure and browser-safe; what arrives is read with these schemas.
 */

/** A shared whale's definition, as JSON, at most. */
export const WHALE_DEF_MAX = 400_000;

export const WHALE_FIELDS = ['name', 'icon', 'look', 'trigger', 'steps', 'access', 'limits', 'paused', 'project', 'carries'] as const;
export type WhaleField = (typeof WHALE_FIELDS)[number];

const ProjectSchema = z.object({ name: z.string().min(1).max(200), origin: z.string().max(500).optional() });

/** What is one for both: never a chat, what it knows about a person, how it reaches them, or a variable's value. */
export const WhaleDefSchema = z.object({
  name: z.string().min(1).max(80),
  icon: z.string().min(1).max(40),
  // A look from a newer Beluga that this one doesn't know is drawn plainer; the whale still comes.
  look: z
    .object({ name: z.string().min(1).max(BOT_NAME_MAX), species: z.string().max(40), tint: z.string().max(40), wears: z.string().max(40).optional(), manner: z.enum(MANNERS).optional().catch(undefined) })
    .transform(({ name, manner, ...look }) => {
      const known = lookOf(look);
      return { name, species: known.species, tint: known.tint, ...(look.wears === undefined ? {} : { wears: known.wears }), ...(manner === undefined ? {} : { manner }) };
    }),
  trigger: TriggerSchema,
  steps: z.array(StepInputSchema.and(z.object({ id: z.string().min(1).max(40), name: z.string().max(80) }))).min(1).max(20).refine((steps) => new Set(steps.map((x) => x.id)).size === steps.length, 'Two steps with one id'),
  access: z.enum(ACCESS),
  limits: LimitsSchema,
  paused: z.boolean(),
  project: ProjectSchema.optional(),
  /** The files that go along with it. A Beluga from before them leaves this out. */
  carries: CarriesSchema.optional(),
});

export interface WhaleDef extends Pick<Sentinel, 'name' | 'icon' | 'trigger' | 'steps' | 'access' | 'limits' | 'paused'> {
  readonly look: Pick<ReturnType<typeof botOf>, 'name' | 'species' | 'tint' | 'wears' | 'manner'>;
  readonly project?: { readonly name: string; readonly origin?: string };
  readonly carries?: Carries;
}

/** When a field was changed, by whom, and the change it was made on top of. */
const StampSchema = z.object({ at: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1), by: z.string().max(64), was: z.number().int().min(0).optional() });
export type Stamp = z.infer<typeof StampSchema>;
export type Stamps = Readonly<Partial<Record<WhaleField, Stamp>>>;
export const StampsSchema = z.object(Object.fromEntries(WHALE_FIELDS.map((f) => [f, StampSchema.optional()])) as Record<WhaleField, z.ZodOptional<typeof StampSchema>>);

/** A definition in one order of keys, with nothing else in it: two that say the same are the same text. */
/** As it goes over the link (the schema's own type is a mutable one). */
export const wireDef = (d: WhaleDef): z.infer<typeof WhaleDefSchema> => d as unknown as z.infer<typeof WhaleDefSchema>;
export const readDef = (raw: unknown): WhaleDef => WhaleDefSchema.parse(raw) as unknown as WhaleDef;

/** A sentinel's shared part. A factory's account for a step is its owner's own business. */
export function defOf(s: Sentinel, project?: WhaleDef['project']): WhaleDef {
  const { name, species, tint, wears, manner } = botOf(s);
  return readDef({
    name: s.name,
    icon: s.icon,
    look: { name, species, tint, ...(wears ? { wears } : {}), ...(manner ? { manner } : {}) },
    trigger: s.trigger,
    steps: s.steps.map((st) => (st.kind === 'claude' ? withoutAccount(st) : st)),
    access: s.access,
    limits: s.limits,
    paused: s.paused,
    ...(project ? { project } : {}),
  });
}

function withoutAccount({ runsWith: _r, fallbacks, ...st }: Extract<Step, { kind: 'claude' }>): Step {
  return { ...st, ...(fallbacks ? { fallbacks: fallbacks.map(({ runsWith: _w, ...f }) => f) } : {}) };
}

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** The fields two definitions differ in. */
export const differs = (a: WhaleDef, b: WhaleDef): WhaleField[] => WHALE_FIELDS.filter((f) => !same(a[f], b[f]));

const withField = (d: WhaleDef, from: WhaleDef, f: WhaleField): WhaleDef => {
  if (f !== 'project' && f !== 'carries') return { ...d, [f]: from[f] };
  const { [f]: _f, ...rest } = d;
  return (from[f] ? { ...rest, [f]: from[f] } : rest) as WhaleDef;
};
export const withFields = (d: WhaleDef, from: WhaleDef, fields: readonly WhaleField[]): WhaleDef => readDef(fields.reduce((x, f) => withField(x, from, f), d));

// ---------------------------------------------------------------- two people change it

/** The changes one person made, each stamped later than what it replaces, whatever the two clocks say. */
export const stamped = (stamps: Stamps, fields: readonly WhaleField[], by: string, now: number): Stamps => ({ ...stamps, ...Object.fromEntries(fields.map((f) => [f, { at: Math.max(now, (stamps[f]?.at ?? 0) + 1), by, was: stamps[f]?.at ?? 0 }])) });

const later = (a: Stamp | undefined, b: Stamp | undefined): boolean => (a?.at ?? 0) > (b?.at ?? 0) || (a !== undefined && b !== undefined && a.at === b.at && a.by > b.by);

export interface Versioned {
  readonly def: WhaleDef;
  readonly stamps: Stamps;
}
export interface Merged extends Versioned {
  /** The fields that came from the other side. */
  readonly took: readonly WhaleField[];
  /** Of those, the ones that take the place of a change here the other side hadn't seen. */
  readonly over: readonly WhaleField[];
  /** The other side lacks something that is here. */
  readonly ahead: boolean;
}

/** One version out of two: field by field, the later change. Both sides come to the same. */
export function mergeWhale(mine: Versioned, theirs: Versioned): Merged {
  const took = WHALE_FIELDS.filter((f) => later(theirs.stamps[f], mine.stamps[f]));
  const over = took.filter((f) => mine.stamps[f] !== undefined && mine.stamps[f].by !== theirs.stamps[f]!.by && theirs.stamps[f]!.was !== mine.stamps[f].at && !same(mine.def[f], theirs.def[f]));
  return {
    def: withFields(mine.def, theirs.def, took),
    stamps: { ...mine.stamps, ...Object.fromEntries(took.map((f) => [f, theirs.stamps[f]])) },
    took,
    over,
    ahead: WHALE_FIELDS.some((f) => later(mine.stamps[f], theirs.stamps[f])),
  };
}

// ---------------------------------------------------------------- the line: at once, or after a yes

/** The parts of a step that run nothing and reach nowhere. Its name isn't one: an agent is told it. Any other part, and one a later Beluga adds, waits. */
const HARMLESS: ReadonlySet<string> = new Set(['timeoutSec']);
const HARMLESS_IN: Partial<Record<Step['kind'], ReadonlySet<string>>> = { notify: new Set(['title', 'body', 'phone']) };

/** How a number is shown, not where it comes from. */
const shownAs = (was: MeasureStep, next: MeasureStep): MeasureStep['metrics'] =>
  was.metrics.map((m) => {
    const n = next.metrics.find((x) => x.name === m.name);
    if (!n) return m;
    const { label: _l, unit: _u, better: _b, ...how } = m;
    return { ...how, ...(n.label !== undefined ? { label: n.label } : {}), ...(n.unit ? { unit: n.unit } : {}), ...(n.better ? { better: n.better } : {}) };
  });

/** The step its owner said yes to, with what the change has that is harmless. */
function stepUsed(was: Step, next: Step | undefined): Step {
  if (!next || next.kind !== was.kind) return was;
  // Words with a slot in them would be filled in here, with what is this person's: they wait.
  const fills = (k: string, v: unknown): boolean => typeof v === 'string' && v.includes('{{') && v !== (was as unknown as Record<string, unknown>)[k];
  const harmless = Object.fromEntries(Object.entries(next).filter(([k, v]) => (HARMLESS.has(k) || HARMLESS_IN[was.kind]?.has(k)) && !fills(k, v)));
  return { ...was, ...harmless, ...(was.kind === 'measure' ? { metrics: shownAs(was, next as MeasureStep) } : {}) } as Step;
}

/** How many times a day a clock starts it. */
function timesADay(t: Extract<Trigger, { kind: 'schedule' }>): number {
  switch (t.every) {
    case 'minutes':
      return (24 * 60) / scheduleMinutes(t);
    case 'hours':
      return 24 / (t.hours ?? 1);
    case 'other-day':
      return 1 / 2;
    case 'week':
      return new Set(t.days?.length ? t.days : [1]).size / 7;
    case 'month':
      return 1 / 30;
    case 'cron':
      return cronDaily(t.cron);
    default:
      return 1;
  }
}

/** Only the time differs, and it doesn't run more often for it: the same clock, set otherwise. One that runs once would run again for a new time. */
const onlyTimes = (was: Trigger, next: Trigger): boolean => was.kind === 'schedule' && next.kind === 'schedule' && timesADay(next) <= timesADay(was);

/** Limits that hold it back more count; what would let it run longer, or more, on this person's plan stays as agreed. None (0) is no limit. */
function limitsUsed({ perDay, ...was }: WhaleDef['limits'], next: WhaleDef['limits']): WhaleDef['limits'] {
  const tighter = (a: number | undefined, b: number | undefined): number | undefined => ((b || Infinity) <= (a || Infinity) ? b : a);
  const most = tighter(perDay, next.perDay);
  return { minutes: Math.min(was.minutes, next.minutes), pauseAfter: tighter(was.pauseAfter, next.pauseAfter)!, ...(most === undefined ? {} : { perDay: most }) };
}

export interface WhaleLine {
  /** What this computer goes by now. */
  readonly use: WhaleDef;
  /** What waits for its owner's yes, in words after "change …"; none: `use` is the newest. */
  readonly waits: readonly string[];
}

/**
 * What a computer uses of a definition the other person may have changed. `agreed`: what its owner
 * said yes to. `trusts`: they trust that friend fully, so all of it counts at once. Else whatever this
 * computer would execute or reach (a step, a prompt, an address, a trigger, the access, the project)
 * stays as agreed until they tap Use It, and so does running more often, longer or without a limit: it
 * is their plan it uses. The name, the look, another time, a tighter limit, going to sleep and what it
 * tells count at once. `sleeps`: its owner put it to sleep here, so only they wake it here.
 */
export function whaleLine(agreed: WhaleDef, newest: WhaleDef, trusts: boolean, sleeps = false): WhaleLine {
  if (trusts) return { use: newest, waits: [] };
  const use = readDef({
    ...agreed,
    name: newest.name,
    icon: newest.icon,
    look: newest.look,
    limits: limitsUsed(agreed.limits, newest.limits),
    paused: newest.paused || sleeps,
    trigger: onlyTimes(agreed.trigger, newest.trigger) ? newest.trigger : agreed.trigger,
    steps: agreed.steps.map((st) => stepUsed(st, newest.steps.find((x) => x.id === st.id))),
  });
  return { use, waits: same(use, newest) ? [] : changesIn(use, newest) };
}

const asSentinel = (d: WhaleDef): Sentinel => ({ id: '', icon: d.icon, name: d.name, trigger: d.trigger, steps: d.steps, access: d.access, limits: d.limits, notify: 'off', paused: d.paused, failures: 0, createdAt: 0, updatedAt: 0 });

/** What differs, in Beluga's own words, each after "change …". */
export function changesIn(was: WhaleDef, next: WhaleDef): string[] {
  const said = [
    ...(was.name !== next.name ? [`what I am for (“${next.name}”)`] : []),
    ...(!same(was.look, next.look) ? [was.look.name !== next.look.name ? `my name (${next.look.name})` : was.look.manner !== next.look.manner ? 'how I talk' : 'how I look'] : []),
    ...mendOf(asSentinel(was), asSentinel(next)).changes.filter((c) => !c.startsWith('when I run')),
    ...(!same(was.trigger, next.trigger) ? [`when I run (${lower(scheduleSentence(next.trigger))} instead of ${lower(scheduleSentence(was.trigger))})`] : []),
    ...(was.paused !== next.paused ? [next.paused ? 'that I am awake (I sleep now)' : 'that I sleep (I am awake now)'] : []),
    ...(was.access !== next.access ? [`my access (${ACCESS_INFO[next.access].label} instead of ${ACCESS_INFO[was.access].label})`] : []),
    ...(!same(was.carries, next.carries) ? [filesWords(was, next)] : []),
    ...(!same(was.project, next.project) ? [`the project I work in (${next.project?.name ?? 'none'})`] : []),
  ];
  return said.length || same(was, next) ? said : ['how I work'];
}
/** The files that are new or have other content. */
export const newFiles = (was: WhaleDef, next: WhaleDef): Carries['files'] => (next.carries?.files ?? []).filter((f) => !was.carries?.files.some((x) => x.name === f.name && x.sha === f.sha));
function filesWords(was: WhaleDef, next: WhaleDef): string {
  const names = newFiles(was, next).map((f) => baseName(f.name));
  return names.length ? `${names.length === 1 ? 'a file' : `${names.length} files`} I use (${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''})` : 'the files I use';
}
const lower = (t: string): string => t.charAt(0).toLowerCase() + t.slice(1);

/** Before and after, side by side, for the card with Use It: only what differs and would run here. All of it: a part left out is one nobody said yes to. */
export interface BeforeAfter {
  readonly what: string;
  readonly was?: string;
  readonly now?: string;
}

export function beforeAfter(was: WhaleDef, next: WhaleDef): BeforeAfter[] {
  const ids = [...new Set([...was.steps, ...next.steps].map((x) => x.id))];
  const steps = ids.flatMap((id): BeforeAfter[] => {
    const [a, b] = [was.steps.find((x) => x.id === id), next.steps.find((x) => x.id === id)];
    return same(a, b) ? [] : [{ what: (b ?? a)!.name, ...(a ? { was: stepText(a) } : {}), ...(b ? { now: stepText(b) } : {}) }];
  });
  const order = !steps.length && !same(was.steps, next.steps) ? [{ what: 'The order', was: was.steps.map((x) => x.name).join('\n'), now: next.steps.map((x) => x.name).join('\n') }] : [];
  return [
    ...(same(was.trigger, next.trigger) ? [] : [{ what: 'When', was: triggerText(was.trigger), now: triggerText(next.trigger) }]),
    ...(was.paused === next.paused ? [] : [{ what: 'Sleep', was: was.paused ? 'Asleep' : 'Awake', now: next.paused ? 'Asleep' : 'Awake' }]),
    ...(same(was.limits, next.limits) ? [] : [{ what: 'Limits', was: limitsText(was.limits), now: limitsText(next.limits) }]),
    ...(was.access === next.access ? [] : [{ what: 'Access', was: ACCESS_INFO[was.access].label, now: ACCESS_INFO[next.access].label }]),
    ...(same(was.project, next.project) ? [] : [{ what: 'Project', was: was.project?.name ?? 'None', now: next.project?.name ?? 'None' }]),
    ...steps,
    ...order,
    ...[...new Set([...(was.carries?.files ?? []), ...(next.carries?.files ?? [])].map((f) => f.name))].flatMap((name): BeforeAfter[] => {
      const [a, b] = [was, next].map((d) => d.carries?.files.find((f) => f.name === name));
      return a?.sha === b?.sha ? [] : [{ what: name, ...(a ? { was: `${a.size} bytes` } : {}), ...(b ? { now: a ? `Other content, ${b.size} bytes` : `New, ${b.size} bytes` } : {}) }];
    }),
  ];
}

/** The same in one sentence, for the offer. */
export const limitsWords = (l: WhaleDef['limits']): string => `A run may take ${l.minutes} minutes${l.perDay ? `, and it runs ${l.perDay} times a day at most` : ', with no limit of runs a day'}.`;
const limitsText = (l: WhaleDef['limits']): string => [`${l.minutes} minutes for a run`, l.perDay ? `${l.perDay} runs a day at most` : 'No limit of runs a day', l.pauseAfter ? `Sleeps after ${l.pauseAfter} failure${l.pauseAfter === 1 ? '' : 's'} in a row` : 'Goes on however often it fails'].join('\n');
const triggerText = (t: Trigger): string => (t.kind === 'schedule' || t.kind === 'once' || t.kind === 'manual' ? scheduleSentence(t) : `${scheduleSentence(t)}\n${rest(t, ['kind'])}`);
const rest = (x: object, not: readonly string[]): string => Object.entries(x).flatMap(([k, v]) => (not.includes(k) || v === undefined || v === '' ? [] : [`${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`])).join('\n');

/** All of a step a person must see to know what it does: every field that isn't its id, name or kind. */
export function stepText(st: Step): string {
  const main = st.kind === 'claude' ? st.prompt : st.kind === 'script' ? [st.command, st.code].filter(Boolean).join('\n\n') : st.kind === 'http' ? `${st.method} ${st.url}` : '';
  const left = rest(st, ['id', 'name', 'kind', ...(st.kind === 'claude' ? ['prompt'] : st.kind === 'script' ? ['command', 'code'] : st.kind === 'http' ? ['method', 'url'] : [])]);
  return [main, left].filter(Boolean).join('\n\n') || STEP_INFO[st.kind].label;
}

// ---------------------------------------------------------------- where it can run

/** An address inside one home's or office's network. */
const PRIVATE_HOST = /\bhttps?:\/\/(?:[^/\s@]*@)?(?:10\.\d|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|\[f[cd])/i;
export const ITS_BROWSER = /claude[- ]in[- ]chrome|\b(?:my|the user[’']s) (?:own )?(?:browser|chrome)\b/i;
/** Beluga's own data filled in: the tasks and chats of the computer it runs on, never another person's. */
const OWN_DATA = /\{\{\s*(?:tasks|worktrees|plans)\s*\}\}/i;

/** Why only the computer it was made on can do this one, after "it …"; undefined: a friend's can too. */
export function onlyAtHome(d: WhaleDef): string | undefined {
  switch (d.trigger.kind) {
    case 'computer':
      return 'listens to that computer';
    case 'webhook':
      return 'is called at an address on that computer';
    case 'beluga':
      return 'watches what happens in Beluga there';
    case 'after':
      return 'runs after another whale there';
    case 'stripe':
      return 'uses the Stripe connection there';
    case 'plastic':
      return 'watches a Plastic project there';
    case 'linear':
      return 'uses the Linear key there';
    case 'mail':
      return 'reads its owner’s mail';
    case 'calendar':
      return 'reads its owner’s calendar';
    case 'github':
      if (d.trigger.what === 'mentioned') return 'looks for its owner’s name on GitHub';
      break;
    default:
  }
  if (LOCAL_HOST.test(JSON.stringify(d.trigger))) return 'watches something that runs on that computer';
  for (const st of d.steps) {
    const text = JSON.stringify(st).replace(/\\n/g, ' ');
    if (st.kind === 'chat') return 'writes in a chat there';
    if (st.kind === 'message' || st.kind === 'friend') return 'writes to people as its owner';
    if (st.kind === 'trigger') return 'starts another whale there';
    if (st.kind === 'measure' && st.source && LOCAL_FILE.has(st.source.kind)) return 'reads files on that computer';
    if ((st.kind === 'claude' && BELUGA_OWN.test(st.prompt)) || OWN_DATA.test(text)) return 'works with the tasks and chats there';
    if (st.kind === 'claude' && ITS_BROWSER.test(st.prompt)) return 'uses the browser that is signed in there';
    if (HOME_PATH.test(text)) return 'uses files on that computer';
    if (LOCAL_HOST.test(text) || PRIVATE_HOST.test(text)) return 'uses something on the network there';
  }
  return undefined;
}

export interface WhaleNeeds {
  /** Variables, by name. */
  readonly variables: readonly string[];
  /** Of those, the ones that stand in for each other (`process.env.A || process.env.B`): one of each group is enough. */
  readonly either: ReadonlyArray<readonly string[]>;
  /** A step reads the project's own database, found by a name it doesn't say (views/database-url.ts). */
  readonly database: boolean;
  readonly programs: readonly string[];
  /** Signed in to GitHub (gh). */
  readonly github: boolean;
  readonly projects: ReadonlyArray<{ readonly name: string; readonly origin?: string }>;
}

const PROGRAMS = ['gh', 'git', 'node', 'npm', 'npx', 'python3', 'ruby', 'perl', 'jq', 'curl', 'docker', 'psql', 'sqlite3', 'ffmpeg', 'bun', 'deno', 'go', 'cargo'] as const;
const INTERPRETER: Readonly<Record<string, string>> = { python: 'python3', node: 'node', ruby: 'ruby', perl: 'perl', zsh: 'zsh', bash: 'bash' };
/** What Beluga itself gives a step. */
const GIVEN = /^(?:SENTINEL_|WHALE_(?:RUN_DIR|TRIGGER|PREVIOUS|PREVIOUS_FILE|FILES)$)/;
const IN_CODE = /process\.env\.([A-Z][A-Z0-9_]{2,})|process\.env\[['"]([A-Z][A-Z0-9_]{2,})['"]\]|os\.environ(?:\.get\(|\[)\s*['"]([A-Z][A-Z0-9_]{2,})['"]|os\.getenv\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]|ENV\[['"]([A-Z][A-Z0-9_]{2,})['"]\]/g;

const ENV_REF = String.raw`process\.env\.[A-Z][A-Z0-9_]{2,}`;
const EITHER = new RegExp(`${ENV_REF}(?:\\s*(?:\\|\\||\\?\\?)\\s*${ENV_REF})+`, 'g');
/** The words of a comment name no program. An address isn't one. */
const COMMENTS = /\/\*[\s\S]*?\*\/|(?<=^|[\s;,{}()])\/\/.*$|(?<=^|\s)#.*$/gm;
/** Programs whose name is also a word of a sentence or a query: only where a command starts. */
const ALSO_A_WORD: ReadonlySet<string> = new Set(['go']);
const callsIt = (p: string): RegExp => new RegExp(ALSO_A_WORD.has(p) ? `(?:^|[;&|(\`])[ \\t]*${p}(?=\\s|$)` : `(?:^|[\\s;&|(\`])${p}(?=\\s|$)`, 'm');

/** The variables it lacks where `has` says what is there. */
export const variablesLacked = (n: Pick<WhaleNeeds, 'variables' | 'either'>, has: (name: string) => boolean): string[] => n.variables.filter((v) => !has(v) && !n.either.some((g) => g.includes(v) && g.some(has)));

/** Names a shell always has. */
const ALWAYS: ReadonlySet<string> = new Set(['HOME', 'PATH', 'USER', 'SHELL', 'PWD', 'TMPDIR', 'LANG', 'TZ']);
const NAMED = /\$\{?([A-Z][A-Z0-9_]{2,127})\}?/g;
/** One a script sets itself. */
const SETS = /(?:^|[\s;&(])([A-Z][A-Z0-9_]{2,127})=|\bfor\s+([A-Z][A-Z0-9_]{2,127})\s+in\b|\bread\s+(?:-[a-z]+\s+)?([A-Z][A-Z0-9_]{2,127})\b/gm;
const VARIABLES_MOST = 100;

/** What of a step runs or goes out. Its name, or what a notification says, names no variable: a friend changes those without a yes. */
function runsIn(st: Step): string {
  if (st.kind === 'script') return `${st.command}\n${st.code ?? ''}`;
  if (st.kind === 'http') return [st.url, ...Object.values(st.headers), st.body ?? ''].join('\n');
  if (st.kind === 'claude') return st.prompt;
  return st.kind === 'measure' && st.source ? Object.values(st.source).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join('\n') : '';
}

const eitherIn = (text: string): string[][] => [...text.matchAll(EITHER)].map((m) => [...m[0].matchAll(IN_CODE)].map((x) => x[1]!));
/** A program another language starts: the first word of a list, or of a call. */
const STARTED = new RegExp(`[(\\[]\\s*["'\`](${PROGRAMS.join('|')})(?=["'\` ])`, 'g');

/** What the scripts that go along need, by name: variables they read, programs they start. */
export function codeNeeds(files: ReadonlyArray<{ readonly name: string; readonly text: string }>): Pick<Carries, 'variables' | 'either' | 'programs'> {
  const all = files.map((f) => {
    const shell = /\.(?:sh|bash|zsh)$/i.test(f.name) || /^#!.*sh\b/.test(f.text);
    const code = f.text.replace(COMMENTS, '');
    const sets = new Set([...code.matchAll(SETS)].map((m) => m.slice(1).find(Boolean)!));
    const read = [...code.matchAll(IN_CODE)].map((m) => m.slice(1).find(Boolean)!);
    const named = shell ? [...code.matchAll(NAMED)].map((m) => m[1]!).filter((n) => !sets.has(n)) : [];
    const started = shell ? PROGRAMS.filter((p) => callsIt(p).test(code)) : [...code.matchAll(STARTED)].map((m) => m[1]!);
    return { variables: [...read, ...named], either: eitherIn(code), programs: started };
  });
  return {
    variables: [...new Set(all.flatMap((x) => x.variables))].filter((n) => !GIVEN.test(n) && !ALWAYS.has(n)).sort().slice(0, VARIABLES_MOST),
    either: all.flatMap((x) => x.either).map((g) => g.slice(0, 10)).slice(0, 30),
    programs: [...new Set(all.flatMap((x) => x.programs))].sort(),
  };
}

/** What it needs at a place, by name only. */
export function whaleNeeds(d: WhaleDef): WhaleNeeds {
  const scripts = d.steps.flatMap((st) => (st.kind === 'script' ? [`${st.command}\n${st.code ?? ''}`] : st.kind === 'measure' && st.source?.kind === 'command' ? [st.source.command] : []));
  const text = scripts.join('\n');
  const sets = new Set([...text.matchAll(SETS)].map((m) => m.slice(1).find(Boolean)!));
  const named = d.steps.flatMap((st) => [...runsIn(st).matchAll(NAMED)].map((m) => m[1]!));
  const inCode = [...text.matchAll(IN_CODE)].map((m) => m.slice(1).find(Boolean)!);
  const envs = d.steps.flatMap((st) => { const env = st.kind === 'measure' ? (st.source as { readonly env?: unknown } | undefined)?.env : undefined; return typeof env === 'string' && /^[A-Z][A-Z0-9_]*$/.test(env) ? [env] : []; });
  const variables = [...new Set([...named, ...inCode, ...envs, ...(d.carries?.variables ?? []), ...(d.trigger.kind === 'sentry' ? ['SENTRY_TOKEN'] : triggerVariables(d.trigger))])].filter((n) => !GIVEN.test(n) && !ALWAYS.has(n) && !sets.has(n)).sort().slice(0, VARIABLES_MOST);
  const either = [...eitherIn(text), ...(d.carries?.either ?? [])];
  const code = text.replace(COMMENTS, '');
  const calls = PROGRAMS.filter((p) => callsIt(p).test(code));
  const sources = d.steps.flatMap((st) => (st.kind === 'measure' && st.source?.kind === 'postgres' ? ['psql'] : []));
  const languages = d.steps.flatMap((st) => (st.kind === 'script' && st.code?.trim() && st.language && INTERPRETER[st.language] ? [INTERPRETER[st.language]!] : []));
  const github = d.trigger.kind === 'github' || d.steps.some((st) => st.kind === 'pr' || st.kind === 'merge') || calls.includes('gh') || Boolean(d.carries?.programs.includes('gh'));
  const projects = [...(d.project ? [d.project] : []), ...d.steps.flatMap((st) => (st.in ? [st.in] : []))];
  const database = d.steps.some((st) => st.kind === 'measure' && st.source?.kind === 'postgres' && !st.source.env && !st.source.url);
  return { variables, either, database, programs: [...new Set([...calls, ...languages, ...(d.carries?.programs ?? []), ...sources, ...(github ? ['gh'] : [])])], github, projects: projects.filter((p, i) => projects.findIndex((x) => x.name === p.name) === i) };
}
