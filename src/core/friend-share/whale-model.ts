import { type Access, scheduleSentence } from '../sentinel/model.js';
import type { BeforeAfter, WhaleDef } from '../sentinel/whale-def.js';

/**
 * Whales shared with friends, as the screens see them (whales.ts keeps them). Names of variables only,
 * never a value. Browser-safe: types and words.
 */

/** Something it lacks on this computer. */
export interface WhaleLacks {
  readonly variables: readonly string[];
  /** In words: "the program jq", "a GitHub sign-in (gh)", "the project landing". */
  readonly others: readonly string[];
}

/** One of your whales a friend has too, or a friend's you accepted. */
export interface WhaleShare {
  readonly id: string;
  /** Its id among the whales here. */
  readonly sentinelId: string;
  readonly peerId: string;
  readonly name: string;
  /** This computer is its home: it was made here, and runs here. */
  readonly home: boolean;
  /** They haven't answered yet. */
  readonly offered?: true;
  /** Who runs it now. `nobody`: its home is away, and the other can't or may not step in. */
  readonly runs: 'home' | 'friend' | 'nobody';
  /** Why only its home can do it, after "it …". */
  readonly only?: string;
  readonly lacks?: WhaleLacks;
  /** On their computer it can't step in now, for lack of these. */
  readonly theirLacks?: readonly string[];
  /** Its times are its home's: that time zone, when it isn't yours. */
  readonly tz?: string;
  /** You left it to its home: it never runs here. */
  readonly leftToHome?: true;
  /** Their change that runs something, until you tap Use It: in words, and side by side. */
  readonly waits?: { /** What the card shows: a yes is to that one. */ readonly version: string; readonly changes: readonly string[]; readonly parts: readonly BeforeAfter[]; readonly at: number; /** You said Not Now: on its page only. */ readonly later?: true };
  /** They still go by the version they said yes to. */
  readonly theyWait?: true;
}

/** A friend wants to share a whale with you: yours once you accept. */
export interface WhaleOffer {
  readonly id: string;
  /** What the card shows: a yes is to that one. */
  readonly version: string;
  readonly peerId: string;
  readonly name: string;
  readonly def: WhaleDef;
  readonly only?: string;
  readonly lacks: WhaleLacks;
  readonly at: number;
  /** Yours alone once you accept: your accounts, your data, and nothing goes back. */
  readonly clone?: true;
  /** What you fill in yourself, in words ("your email address"). */
  readonly blanks?: readonly string[];
}

/** A friend's computer lacks a variable of a whale you share. */
export interface WhaleVarAsk {
  readonly id: string;
  readonly sentinelId: string;
  readonly peerId: string;
  readonly name: string;
  readonly whale: string;
  readonly variable: string;
  readonly at: number;
}

export interface WhaleShares {
  readonly shares: readonly WhaleShare[];
  readonly offers: readonly WhaleOffer[];
  readonly asks: readonly WhaleVarAsk[];
}
export const NO_WHALES: WhaleShares = { shares: [], offers: [], asks: [] };

const list = (words: readonly string[]): string => (words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)!}`);

export const lacksWords = (l: WhaleLacks): string => list([...l.variables, ...l.others]);
export const lacksAny = (l: WhaleLacks | undefined): boolean => Boolean(l && (l.variables.length || l.others.length));
export const offerWords = (o: Pick<WhaleOffer, 'name' | 'def' | 'clone'>): string => (o.clone ? `${o.name} gives you a whale like ${o.def.look.name}` : `${o.name} wants to share ${o.def.look.name} with you`);
/** What a whale of your own from a friend means, before you accept. */
export const cloneWords = (o: Pick<WhaleOffer, 'name'>): string => `It is yours alone. It runs on your computers, with your accounts and your data. ${o.name} never sees what it finds. It sleeps until you wake it.`;
export const varAskWords = (a: Pick<WhaleVarAsk, 'name' | 'variable' | 'whale'>): string => `${a.name} asks for ${a.variable}, for ${a.whale}`;
export const varAskSees = (a: Pick<WhaleVarAsk, 'name' | 'whale'>): string => `${a.whale} needs it on ${a.name}’s computer when it steps in there. The value goes straight to that computer, for this whale only.`;
export const waitsWords = (s: Pick<WhaleShare, 'name'>, whale: string): string => `${s.name} changed ${whale}`;

/** What it may do on your computer, said before you accept. */
export const ACCESS_THERE: Readonly<Record<Access, string>> = {
  look: 'It only looks. Nothing is changed.',
  work: 'It may change files in a worktree of its own and open pull requests.',
  ship: 'It may change files, open pull requests and merge them.',
};

/** The offer in words, for a screen without room for the whole card: what it does, when, with what power, and what is missing. */
export function offerSees(o: WhaleOffer): string {
  const steps = o.def.steps.map((x) => x.name).join(', ');
  if (o.clone) return `${o.def.name}. ${scheduleSentence(o.def.trigger)}: ${steps}. ${ACCESS_THERE[o.def.access]} ${cloneWords(o)}`;
  const lacks = lacksAny(o.lacks) ? ` To step in on your computer it lacks ${lacksWords(o.lacks)}.` : '';
  const where = o.only ? `It runs on ${o.name}’s computer only: it ${o.only}.` : `It runs on ${o.name}’s computer. When that one is off, it runs on yours instead.${lacks}`;
  return `${o.def.name}. ${scheduleSentence(o.def.trigger)}: ${steps}. ${ACCESS_THERE[o.def.access]} ${where} You both get what it finds.`;
}

/** Where it runs and who steps in, in one or two sentences. */
export function livesWords(s: WhaleShare): string {
  const theirs = `${s.name}’s computer`;
  if (s.offered) return `${s.name} hasn’t answered yet. Nothing is theirs before they accept.`;
  if (s.only) return s.home ? `Only your computer can do this one: it ${s.only}. ${s.name} gets what I find.` : `Only ${theirs} can do this one: it ${s.only}. You get what I find.`;
  if (s.home) {
    if (s.runs === 'friend') return `I am on ${theirs} right now.`;
    return s.theirLacks?.length ? `I run on your computer. ${theirs} can’t step in yet: it lacks ${list(s.theirLacks)}.` : `I run on your computer. When it is off, I run on ${theirs} instead.`;
  }
  if (s.leftToHome) return `I run on ${theirs} only. You get what I find.`;
  if (s.runs === 'friend') return `${theirs} is away, so I run on yours now.`;
  if (lacksAny(s.lacks)) return `I run on ${theirs}. I can’t step in here yet: ${lacksWords(s.lacks!)} ${s.lacks!.variables.length + s.lacks!.others.length === 1 ? 'is' : 'are'} missing.`;
  return `I run on ${theirs}. When that one is off, I go on here.`;
}
