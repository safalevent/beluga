import { CREATURE_TINTS } from '../../shared/creature.js';
import type { Step } from './model.js';
import { type WhaleDef, readDef } from './whale-def.js';

/**
 * A whale given to a friend to be theirs alone (docs/sentinel-bots.md, Shared with a friend): the same
 * steps, with their accounts and their data. What is the giver's own is found here and taken out before
 * it goes, each where the giver sees it. Pure and browser-safe: the sheet and the daemon do the same.
 */

export type PersonalKind = 'email' | 'name' | 'home' | 'number';
export interface Personal {
  readonly kind: PersonalKind;
  /** As it stands in the steps. */
  readonly text: string;
  /** What stands there in the friend's. */
  readonly becomes: string;
}

export interface Clone {
  readonly def: WhaleDef;
  /** What was found, and taken out unless the giver keeps it in. */
  readonly personal: readonly Personal[];
  /** Files on the giver's computer that its steps name. They don't go. */
  readonly files: readonly string[];
  /** Steps that only make sense for the giver, by name. They don't go. */
  readonly without: readonly string[];
}

const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** A person's home folder, written out. */
const HOME = /(?:\/Users\/|\/home\/|[A-Za-z]:\\+Users\\+)[^\s/\\"'`]+/g;
/** A file, a customer, an account: a number this long names one thing of one person. */
const NUMBER = /(?<![\w.#-])\d{9,}(?![\w.-])/g;
const FILE = /(?:\$HOME|\$\{HOME\}|~|\/Users\/[^\s/"'`]+|\/home\/[^\s/"'`]+)\/[^\s"'`;|&<>()$*?{}:,\\]+/g;
/** Steps that use the giver's own chats, people and other whales. */
const GIVERS: ReadonlySet<Step['kind']> = new Set(['chat', 'message', 'friend', 'trigger']);
/** What a mirrored whale would show the friend of the giver's private life. */
const PRIVATE = /\b(?:gmail|e-?mails?|inbox|imap|mailbox|calendar|whatsapp|imessage|messages\.app|contacts|bank|health|diary)\b|\bmail\.\w+/i;

const strings = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []);
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether it reads what is private: its owner's mail, calendar, messages. */
export const readsPrivate = (def: Pick<WhaleDef, 'name' | 'steps' | 'trigger'>): boolean => def.trigger.kind === 'mail' || def.trigger.kind === 'calendar' || PRIVATE.test([def.name, ...strings(def.steps)].join('\n'));

function personalIn(texts: readonly string[], names: readonly string[]): Personal[] {
  const all = texts.join('\n');
  const each = (re: RegExp): string[] => [...new Set([...all.matchAll(re)].map((m) => m[0]))];
  const mine = [...new Set(names.flatMap((n) => n.split(/\s+/)).filter((n) => n.length > 2))];
  const said = mine.filter((n) => new RegExp(`(?<![\\p{L}\\d])${escaped(n)}(?![\\p{L}\\d])`, 'iu').test(all));
  return [
    ...each(EMAIL).filter((e) => !/^(?:noreply|no-reply)@|@example\./i.test(e)).map((text) => ({ kind: 'email' as const, text, becomes: '[your email address]' })),
    ...each(HOME).map((text) => ({ kind: 'home' as const, text, becomes: '$HOME' })),
    ...said.map((text) => ({ kind: 'name' as const, text, becomes: '[your name]' })),
    ...each(NUMBER).map((text) => ({ kind: 'number' as const, text, becomes: '[your number]' })),
  ];
}

/**
 * The same in a file that goes along (carry.ts). It must still run: a name is only one between other words,
 * never part of a word of the code, and a number only one that stands in quotes.
 */
export function personalInFile(text: string, names: readonly string[]): Personal[] {
  const quoted = new Set([...text.matchAll(/(["'`])(\d{9,40})\1/g)].map((m) => m[2]!));
  return personalIn([text], names).filter((p) => (p.kind === 'name' ? inFile(p).test(text) : p.kind !== 'number' || quoted.has(p.text)));
}
const inFile = (p: Personal): RegExp => (p.kind === 'name' ? new RegExp(`(?<![\\p{L}\\d_./@$-])${escaped(p.text)}(?![\\p{L}\\d_/@(=-]|\\.\\w)`, 'giu') : p.kind === 'number' ? new RegExp(`(?<=(["'\`]))${escaped(p.text)}(?=\\1)`, 'g') : new RegExp(escaped(p.text), 'g'));
export const cleanFile = (text: string, out: readonly Personal[]): string => out.reduce((t, p) => t.replace(inFile(p), () => p.becomes), text);

const swapped = (value: unknown, out: readonly Personal[]): unknown => {
  if (typeof value === 'string') {
    return out.reduce((t, p) => t.replace(p.kind === 'name' ? new RegExp(`(?<![\\p{L}\\d])${escaped(p.text)}(?![\\p{L}\\d])`, 'giu') : new RegExp(escaped(p.text), 'g'), () => p.becomes), value);
  }
  if (Array.isArray(value)) return value.map((v) => swapped(v, out));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swapped(v, out)])) : value;
};

/** The friend's own, from this one. `names`: what the giver is called. `keep`: found texts the giver leaves in. */
export function cloneOf(def: WhaleDef, names: readonly string[], keep: readonly string[] = []): Clone {
  const steps = def.steps.filter((st) => !GIVERS.has(st.kind));
  const own = { ...def, steps, trigger: def.trigger.kind === 'after' ? ({ kind: 'manual' } as const) : def.trigger, paused: true };
  const { look, project, ...rest } = own;
  const texts = strings(rest);
  const personal = personalIn(texts, names);
  const out = personal.filter((p) => !keep.includes(p.text));
  // A colour of its own, far from this one's: two whales, never taken for one.
  const tint = CREATURE_TINTS[(CREATURE_TINTS.indexOf(look.tint) + Math.floor(CREATURE_TINTS.length / 2)) % CREATURE_TINTS.length]!;
  // Its look and its project are no text of a step: they go as they are, and the sheet names the project.
  const clean = swapped(rest, out) as Omit<typeof own, 'look' | 'project'>;
  // A path a program opens itself knows "~", not a shell's variable.
  const homed = { ...clean, steps: clean.steps.map((st) => (st.kind === 'measure' && st.source && 'path' in st.source ? { ...st, source: { ...st.source, path: st.source.path.replace(/^\$HOME(?=$|[\\/])/, '~') } } : st)) };
  return {
    def: steps.length ? readDef({ ...homed, look: { ...look, tint }, ...(project ? { project } : {}) }) : { ...def, steps: [] },
    personal,
    files: [...new Set(texts.flatMap((t) => [...t.matchAll(FILE)].map((m) => m[0].split('/').at(-1)!.replace(/\.$/, ''))))].filter((f) => f.includes('.')),
    without: def.steps.filter((st) => GIVERS.has(st.kind)).map((st) => st.name),
  };
}

/** The places the friend fills in, as they stand in the steps. */
export const blanksIn = (def: Pick<WhaleDef, 'name' | 'steps' | 'trigger'>): string[] => [...new Set(strings([def.name, def.trigger, def.steps]).flatMap((t) => [...t.matchAll(/\[your (?:email address|name|number)\]/g)].map((m) => m[0].slice(1, -1))))];
