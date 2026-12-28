import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { readNewest } from '../core/place-file.js';
import { writeJson } from '../net/mesh/files.js';

/**
 * This computer's own record of the chats on factories you wrote in from here (BLG-1701): when, and
 * which of your projects your words mentioned. It is what a factory's request is checked against
 * (factory-asks.ts), so nothing the factory says about a chat or a mention counts. Written from the
 * messages as they leave (door.ts), never from what comes back, except the id of a chat a message made.
 */

/** A chat's agent may ask for this long after your last message there. */
export const TURN_MS = 12 * 60 * 60_000;
const KEPT_CHATS = 500;
const MAX_MENTIONED = 50;

const Entry = z.object({ at: z.number(), open: z.boolean(), mentioned: z.array(z.string().max(4096)).max(MAX_MENTIONED) });
type Entry = z.infer<typeof Entry>;
const Kept = z.object({ v: z.literal(1), chats: z.record(z.string(), Entry) });

export interface FactoryChat {
  /** Your last message there: what a request's budget and a Decline are counted from. */
  readonly at: number;
  /** The main folders of the projects your messages there mentioned. */
  readonly mentioned: readonly string[];
}

const keyOf = (factory: string, chat: string): string => `${factory} ${chat}`;

export class FactoryChats {
  private chats: Record<string, Entry>;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    this.chats = read(file);
  }

  /** You sent a message in a chat there, from this computer. */
  said(factory: string, chat: string, roots: readonly string[]): void {
    const key = keyOf(factory, chat);
    const mentioned = [...new Set([...(this.chats[key]?.mentioned ?? []), ...roots])].slice(-MAX_MENTIONED);
    const rest = Object.entries(this.chats).filter(([k]) => k !== key).sort(([, a], [, b]) => b.at - a.at).slice(0, KEPT_CHATS - 1);
    this.chats = Object.fromEntries([[key, { at: this.now(), open: true, mentioned }], ...rest]);
    this.save();
  }

  /**
   * A chat your message started there, whose id is the factory's word: never one you stopped or left
   * long ago, which would open it again.
   */
  made(factory: string, chat: string, roots: readonly string[]): void {
    if (Object.hasOwn(this.chats, keyOf(factory, chat)) && !this.turn(factory, chat)) return;
    this.said(factory, chat, roots);
  }

  /** You stopped its agent (no chat: every agent there): it may ask nothing more until you write there again. */
  stopped(factory: string, chat?: string): void {
    const theirs = (key: string): boolean => (chat === undefined ? key.startsWith(`${factory} `) : key === keyOf(factory, chat));
    if (!Object.keys(this.chats).some(theirs)) return;
    this.chats = Object.fromEntries(Object.entries(this.chats).map(([k, e]) => [k, theirs(k) ? { ...e, open: false } : e]));
    this.save();
  }

  /** You left the factory. */
  forget(factory: string): void {
    this.chats = Object.fromEntries(Object.entries(this.chats).filter(([k]) => !k.startsWith(`${factory} `)));
    this.save();
  }

  /** The chat, while its agent works for a message you sent from here; undefined: not one of those. */
  turn(factory: string, chat: string): FactoryChat | undefined {
    const e = Object.hasOwn(this.chats, keyOf(factory, chat)) ? this.chats[keyOf(factory, chat)] : undefined;
    return e?.open && this.now() - e.at <= TURN_MS ? { at: e.at, mentioned: e.mentioned } : undefined;
  }

  private save(): void {
    writeJson(this.file, { v: 1, chats: this.chats });
  }
}

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** From Send to the message leaving for the factory (a chat or a worktree is made first). */
const TYPED_MS = 10 * 60_000;
const KEPT_TYPED = 50;

/**
 * The messages you typed in a message box of this computer's own window, as they are sent: only a
 * project you typed yourself counts as mentioned. What a button or an agent sends was never noted here,
 * so what it names is asked for like anything else. Each is good for one message.
 */
export class TypedWords {
  private kept: readonly { readonly roots: readonly string[]; readonly sent: string; readonly at: number }[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  /** `roots`: the projects the typed words tag. `sent`: the whole message they go in (its images, its comments). */
  note(roots: readonly string[], sent: string): void {
    const words = plain(sent);
    if (roots.length && words) this.kept = [...this.kept, { roots, sent: words, at: this.now() }].slice(-KEPT_TYPED);
  }

  /** The projects you typed in this message; none: you didn't type it. */
  take(message: string): readonly string[] {
    const words = plain(message);
    this.kept = this.kept.filter((k) => this.now() - k.at <= TYPED_MS);
    const hit = this.kept.find((k) => words.includes(k.sent));
    this.kept = this.kept.filter((k) => k !== hit);
    return hit?.roots ?? [];
  }
}

type NoteTyped = (typed: string, sent: string) => void;
const typedOf = new WeakMap<object, NoteTyped>();
export const attachTypedWords = (session: object, note: NoteTyped): void => void typedOf.set(session, note);
export const noteTyped = (session: object, typed: string, sent: string): void => typedOf.get(session)?.(typed, sent);

function read(file: string): Record<string, Entry> {
  try {
    const parsed = Kept.safeParse(JSON.parse(readNewest(file)));
    return parsed.success ? parsed.data.chats : {};
  } catch {
    return {};
  }
}
