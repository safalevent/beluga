import { randomUUID } from 'node:crypto';
import type { MentionAsk } from '../core/slack/protocol.js';
import type { DaemonFrame } from '../ipc/protocol.js';
import type { AskedBy } from '../shared/asked-by.js';
import { AskAck, ComputerAnswer, type ComputerWant, NEWER_WANTS, NOT_KNOWN } from '../shared/computer-ask.js';

/**
 * The factory's side of asking a member's computer (BLG-1701): a run's request goes back over the
 * link that member's app keeps here, and only over links whose certificate is that member's. The
 * computer decides (machines/factory-asks.ts). One that sleeps keeps its link for a while and says
 * nothing: a request not acknowledged within seconds is answered as offline, so the agent goes on.
 */

/** A computer that is awake says it has the request within this long. */
const ACK_MS = 5_000;
/** Then: your answer to a card (machines/factory-asks.ts ANSWER_MS), a command's time, and room for the link. */
const ANSWER_MS = 8 * 60_000;
const MAX_WAITING = 4;
/** A computer that was given a mention says it started within this long. */
const START_MS = 60_000;

export type MemberAnswer = Omit<ComputerAnswer, 'state'> & { readonly state: ComputerAnswer['state'] | 'offline' | 'old' };

/**
 * What came of a mention offered to a member's computers (BLG-1783). `taken`: one of them has it.
 * `none`: no computer has it, and none will start it. `old`: one is linked that doesn't know
 * mentions. `unsure`: one was given it, and then said nothing more or couldn't start it.
 */
export type MentionTaken = 'taken' | 'none' | 'old' | 'unsure';

interface Link {
  readonly member: string;
  /** Its app takes requests (its hello said so); an older one doesn't. */
  readonly takes: boolean;
  /** The computer's name, as its app says it. */
  readonly computer: string;
  readonly send: (frame: DaemonFrame) => void;
}
interface Pending {
  readonly link: string;
  readonly ack: (state: AskAck) => void;
  readonly done: (answer: MemberAnswer) => void;
}

export interface AskMember {
  readonly member: string;
  readonly chat: string;
  readonly want: ComputerWant;
  /** Only the computer of this name (computers()). */
  readonly computer?: string;
  readonly signal?: AbortSignal;
  /** A card waits for the member now. */
  readonly onAsking?: () => void;
}

export class MemberAsks {
  private readonly links = new Map<string, Link>();
  private readonly pending = new Map<string, Pending>();

  /** Told when a link comes (a mention waits a moment for a computer that is linking again). */
  private readonly waiters = new Set<() => void>();

  constructor(private readonly times: { readonly ackMs?: number; readonly answerMs?: number } = {}) {}

  add(id: string, by: AskedBy, takes: boolean, send: Link['send'], computer?: string): void {
    const name = computer?.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
    this.links.set(id, { member: by.id, takes, send, computer: name || `${by.name}’s computer` });
    for (const heard of [...this.waiters]) heard();
  }

  /** The member's computers linked now that take requests, by name. */
  computers(member: string): string[] {
    return [...new Set([...this.links.values()].filter((l) => l.member === member && l.takes).map((l) => l.computer))];
  }

  /** Its link went: what waited on it is offline now. */
  remove(id: string): void {
    this.links.delete(id);
    for (const p of [...this.pending.values()]) if (p.link === id) p.done({ state: 'offline', text: '' });
  }

  /** What a member's computer said of a request; only the one it was sent to is heard. */
  heard(link: string, frame: { readonly t: 'member_ack' | 'member_answer'; readonly id: string; readonly state?: unknown; readonly answer?: unknown }): void {
    const p = this.pending.get(frame.id);
    if (!p || p.link !== link) return;
    if (frame.t === 'member_ack') {
      const state = AskAck.safeParse(frame.state);
      if (state.success) p.ack(state.data);
      return;
    }
    const answer = ComputerAnswer.safeParse(frame.answer);
    p.done(answer.success ? answer.data : { state: 'refused', text: 'That computer’s answer could not be read.' });
  }

  /** Ask the member's computers, the newest link first, until one knows the chat. */
  async ask(a: AskMember): Promise<MemberAnswer> {
    if ([...this.pending.values()].filter((p) => this.links.get(p.link)?.member === a.member).length >= MAX_WAITING) return { state: 'refused', text: 'Too many requests wait for that computer. Go on, and ask again later.' };
    const theirs = [...this.links].filter(([, l]) => l.member === a.member && (a.computer === undefined || l.computer === a.computer)).reverse();
    const awake = theirs.filter(([, l]) => l.takes);
    if (theirs.length && !awake.length) return { state: 'old', text: '' };
    let last: MemberAnswer = { state: 'offline', text: '' };
    for (const [id, link] of awake) {
      if (a.signal?.aborted) return { state: 'declined', text: 'Stopped.' };
      const said = await this.one(id, link, a);
      const answer: MemberAnswer = said.state === 'refused' && said.text === NOT_KNOWN && NEWER_WANTS.has(a.want.kind) ? { state: 'old', text: '' } : said;
      if (answer.state !== 'offline' && answer.state !== 'not_here') return answer;
      if (last.state !== 'not_here') last = answer;
    }
    return last;
  }

  /**
   * Offer a Slack mention to its author's computers, the newest link first, for a few seconds in all.
   * It has one owner at a time: a computer says it has the mention, and starts it only once it is
   * told to go. One that says so too late is never told, so the factory may run it instead.
   */
  async mention(member: string, ask: MentionAsk): Promise<MentionTaken> {
    const until = Date.now() + (this.times.ackMs ?? ACK_MS);
    const tried = new Set<string>();
    let refused = false;
    let older = false;
    for (let left = until - Date.now(); left > 0; left = until - Date.now()) {
      const theirs = [...this.links].filter(([, l]) => l.member === member);
      const next = theirs.filter(([id, l]) => l.takes && !tried.has(id));
      const [id, link] = next.at(-1) ?? [];
      if (id === undefined || link === undefined) {
        if (older || theirs.some(([, l]) => !l.takes)) return 'old';
        if (refused) return 'none';
        await this.linked(left);
        continue;
      }
      tried.add(id);
      const said = await this.offer(id, link, ask, left / next.length);
      if (said === 'refused') refused = true;
      else if (said === 'old') older = true;
      else if (said !== 'none') return said;
    }
    return older ? 'old' : 'none';
  }

  /** The next link that comes, or `ms`. */
  private linked(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }

  private offer(link: string, to: Link, ask: MentionAsk, ackMs: number): Promise<MentionTaken | 'refused'> {
    const id = randomUUID();
    return new Promise((resolve) => {
      let given = false;
      const done = (said: MentionTaken | 'refused'): void => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(said);
      };
      let timer = setTimeout(() => {
        to.send({ t: 'member_ask_stop', id });
        done('none');
      }, ackMs);
      this.pending.set(id, {
        link,
        ack: () => {
          if (given) return;
          given = true;
          clearTimeout(timer);
          timer = setTimeout(() => done('unsure'), START_MS);
          to.send({ t: 'member_ask_go', id });
        },
        done: (answer) => {
          if (given) return done(answer.state === 'sent' ? 'taken' : 'unsure');
          if (answer.state === 'offline') return done('none');
          done(answer.state === 'refused' && answer.text === NOT_KNOWN ? 'old' : 'refused');
        },
      });
      to.send({ t: 'member_ask', id, ask });
    });
  }

  private one(link: string, to: Link, a: AskMember): Promise<MemberAnswer> {
    const id = randomUUID();
    return new Promise((resolve) => {
      const done = (answer: MemberAnswer): void => {
        clearTimeout(timer);
        a.signal?.removeEventListener('abort', stop);
        this.pending.delete(id);
        resolve(answer);
      };
      const giveUp = (answer: MemberAnswer) => (): void => {
        to.send({ t: 'member_ask_stop', id });
        done(answer);
      };
      const stop = giveUp({ state: 'declined', text: 'Stopped.' });
      let timer = setTimeout(giveUp({ state: 'offline', text: '' }), this.times.ackMs ?? ACK_MS);
      const ack = (state: AskAck): void => {
        clearTimeout(timer);
        timer = setTimeout(giveUp({ state: 'unanswered', text: 'That computer did not answer in time. Go on without it.' }), this.times.answerMs ?? ANSWER_MS);
        if (state === 'asking') a.onAsking?.();
      };
      this.pending.set(id, { link, ack, done });
      a.signal?.addEventListener('abort', stop, { once: true });
      to.send({ t: 'member_ask', id, ask: { chat: a.chat, want: a.want } });
    });
  }
}

const all = new WeakMap<object, MemberAsks>();
export const attachMemberAsks = (session: object, asks: MemberAsks): void => void all.set(session, asks);
export const memberAsksOf = (session: object): MemberAsks | undefined => all.get(session);
