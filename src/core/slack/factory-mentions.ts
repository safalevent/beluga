import { runAsAsker } from '../client-context.js';
import type { SlackMsg } from './reactions.js';
import type { MentionTaken } from '../../factory/ask-member.js';
import { type MentionAsk, type MentionRef, type SlackMine, type TeamApp, mentionId } from './protocol.js';
import type { SlackRoster } from './roster.js';
import { type PlaceToken, claimOf, factoryToken, moveButton, withButtons } from './move.js';
import { type Outcome, type WorkPorts, esc, startHere, verify } from './work.js';
import { whereMention } from './where.js';
import { plainText, withoutMention } from './brief.js';
import type { SlackWeb } from './web.js';

/**
 * Slack mentions that run on a factory (docs/slack.md, Where mentions run; BLG-1540). The factory
 * is a Beluga with the team's app of its own (Connect Slack on its page) and, being always on, most
 * often one of its listeners. A mention comes to it three ways:
 *
 * - Heard here for a member whose own Beluga told it who they are in Slack (`factory.slack.mine`):
 *   it offers the mention to their computers over the links they keep here, and one that takes it
 *   decides everything else. When none does within seconds, the factory runs it (BLG-1783).
 * - Handed over by the author's own Beluga (where.ts chose the factory), as Slack ids only, over
 *   the door: `factory.slack.take`, so the factory knows which member asks.
 * - Heard here for a member with an older Beluga whose computers are all off: it waits in their DM with the bot as it
 *   always did, and when none of their computers took it after a short while, the factory does,
 *   and marks the waiting copy taken.
 *
 * Either way the factory never trusts what brought it: it reads the message from Slack, checks
 * its author is the member's linked Slack user, that it mentions the bot and is at most 3 days old
 * (work.ts verify). Work it starts is that member's (its owner), Open, in the queue, and runs with
 * their default Runs With there. Someone who isn't a member gets a reply only they see.
 */

/** What the factory here gives the Slack bot. */
export interface FactorySlackHere {
  readonly id: string;
  readonly name: () => string;
  /** A live member, by peer id. */
  readonly member: (peer: string) => { readonly id: string; readonly name: string } | undefined;
  /** Start a chat owned by `owner` (Open, queued, their default Runs With). → its chat (`ws:<id>`). */
  readonly start: (owner: { readonly id: string; readonly name: string }, brief: string, ask: string, msg: SlackMsg, where: string) => Promise<string | undefined>;
  /** Offer a mention to a member's computers, over the links they keep here. */
  readonly mention?: (member: string, ask: MentionAsk) => Promise<MentionTaken>;
  /** Members with a computer linked here now. */
  readonly linked?: () => readonly string[];
  /** A chat's place in the factory's queue (1: next). */
  readonly queue?: (chat: string) => number | undefined;
}

/** A member's pause (ms) and their computers' names, as their own Beluga last said (`at` orders them). */
export interface MemberPrefs {
  readonly pausedUntil: number | null;
  readonly at: number;
  readonly computers: readonly string[];
}
const MAX_COMPUTERS = 10;

/** What became of a mention heard here: dealt with, left for the author's mailbox, or not the factory's to pass on. */
export interface Delivered {
  readonly to: 'done' | 'mailbox' | 'other';
  readonly why: string;
  /** It is for their computers only: the factory won't take it later. `told`: its author knows. */
  readonly theirs?: 'told' | 'untold';
}

/** What the factory side needs of the Slack bot (service.ts). */
export interface FactoryMentionPorts {
  readonly here: FactorySlackHere;
  readonly web: () => SlackWeb | undefined;
  readonly app: () => TeamApp | undefined;
  readonly roster: () => SlackRoster | undefined;
  /** Members' Slack accounts as learned (Slack user → peer id), and learning one. */
  readonly known: () => Readonly<Record<string, string>>;
  readonly learn: (user: string, peer: string) => void;
  /** What a member's own Beluga said of their pause and computers, and keeping it. */
  readonly prefs: (peer: string) => MemberPrefs | undefined;
  readonly keepPrefs: (peer: string, prefs: MemberPrefs) => void;
  /** Tell the mention's author, and only them, that they paused Slack. */
  readonly paused: (m: MentionRef, until: number) => Promise<void>;
  /** The parts of a start that are the same for every mention (follow, threads, names, files). */
  readonly work: (msg: SlackMsg) => Omit<WorkPorts, 'web' | 'app' | 'me' | 'computer' | 'start' | 'chat' | 'address' | 'projects' | 'channels' | 'defaultProject'>;
  /** Seen before (and marked seen now). */
  readonly seenBefore: (key: string) => boolean;
  readonly unsee: (key: string) => void;
  /** The mention was read and starts now: its first reaction. */
  readonly heard: (msg: SlackMsg) => void;
  /** The mention's outcome, for the page and its reaction. */
  readonly done: (m: MentionRef, o: Outcome) => void;
  readonly now: () => number;
  /** Run `fn` after `ms` (a timer; tests run it at once). */
  readonly later: (fn: () => void, ms: number) => void;
  readonly log: (line: string) => void;
}

/** How long a mention heard here waits for one of its author's computers before the factory takes it. */
export const FACTORY_GRACE_MS = 150_000;

export type FactoryTake = 'started' | 'followed' | 'refused' | 'waiting' | 'paused' | 'not-member' | 'already' | 'ignored';

/** The started reply's last words when the factory took a mention because the author's computers couldn't be reached (off, or their network down: the factory can't tell). */
export const OFF_NOTE = 'I couldn’t reach your computers, so it runs here. The first summary comes here. After that, follow it in Beluga, or mention me and ask me to reply here.';

export class FactoryMentions {
  constructor(private readonly p: FactoryMentionPorts) {}

  private get place(): PlaceToken {
    return factoryToken(this.p.here.id);
  }

  /** A mention a member's own Beluga handed over (`asker`: that member, as the door says). */
  async handOff(m: MentionRef, asker: string | undefined): Promise<FactoryTake> {
    const app = this.p.app();
    const roster = this.p.roster();
    if (!app || !roster || m.team !== app.team) return 'ignored';
    const member = asker ? this.p.here.member(asker) : undefined;
    // The member who asked must be the one Slack links the author to.
    if (!member || (await roster.peerOf(m.user)) !== member.id || !this.agrees(m.user, member.id)) return this.notMember(m);
    // Learned from the member's own Beluga: from now on a link record alone can't say otherwise.
    if (this.p.known()[m.user] !== member.id) this.p.learn(m.user, member.id);
    return this.run(m, member);
  }

  /**
   * Whether Slack user `user` may be member `peer` here. Anyone with the bot token can write a link
   * record, so what the member's own Beluga said wins: a Slack user learned as another member, or a
   * member learned with another Slack user, is refused.
   */
  private agrees(user: string, peer: string): boolean {
    const known = this.p.known();
    if (known[user] !== undefined) return known[user] === peer;
    return !Object.entries(known).some(([u, p]) => p === peer && u !== user);
  }

  /** A member's own Beluga says who they are in Slack, its computer's name and their pause. Checked like a mention it hands over. */
  async learn(mine: SlackMine, asker: string | undefined): Promise<boolean> {
    const app = this.p.app();
    const roster = this.p.roster();
    const member = asker ? this.p.here.member(asker) : undefined;
    if (!app || !roster || !member || mine.team !== app.team || mine.bot !== app.botUser) return false;
    if ((await roster.peerOf(mine.user)) !== member.id || !this.agrees(mine.user, member.id)) return false;
    if (this.p.known()[mine.user] !== member.id) this.p.learn(mine.user, member.id);
    const was = this.p.prefs(member.id);
    const computers = [mine.computer, ...(was?.computers ?? []).filter((c) => c !== mine.computer)].slice(0, MAX_COMPUTERS);
    // A computer that was off may still have an older pause.
    const newer = !was || mine.at >= was.at;
    this.p.keepPrefs(member.id, { computers, pausedUntil: newer ? mine.pausedUntil : was.pausedUntil, at: newer ? mine.at : was.at });
    return true;
  }

  /** Someone not linked yet, and no friends network here to link them over: a member's computer shows them the Connect link. */
  async greetElsewhere(m: MentionRef): Promise<boolean> {
    for (const member of this.p.here.linked?.() ?? []) if ((await this.p.here.mention?.(member, { mention: m, greet: true })) === 'taken') return true;
    return false;
  }

  /**
   * A member's mention heard here: to one of their computers over the factory's links, else it runs
   * here at once. Only for a member whose own Beluga told the factory who they are: an older one goes
   * the way it always did.
   */
  async deliver(m: MentionRef, peer: string, moved?: true): Promise<Delivered> {
    const member = this.p.here.member(peer);
    const offer = this.p.here.mention;
    if (!member || !offer || this.p.known()[m.user] !== member.id || !this.p.prefs(member.id)) return { to: 'other', why: 'its author’s Beluga hasn’t said who they are here' };
    const said = await offer(member.id, { mention: m, ...(moved ? { moved } : {}) });
    if (said === 'taken') return { to: 'done', why: 'their computer took it over the factory’s link' };
    if (said === 'old') return { to: 'other', why: 'their computer has an older Beluga' };
    // It may have started there: the mailbox and the claim in the thread sort that out, never a second start now.
    if (said === 'unsure') return { to: 'mailbox', why: 'their computer took it and then didn’t say it started' };
    // Moved to their computers with a click: it waits for them.
    if (moved) return { to: 'mailbox', why: 'it was moved to their computers, and none answered', theirs: 'untold' };
    const took = await this.runOff(m, member);
    if (took === 'waiting') return { to: 'mailbox', why: 'it asks for their computer, and none answered', theirs: 'told' };
    return { to: 'done', why: `none of their computers answered, so the factory took it (${took})` };
  }

  /** A mention heard here whose author's Beluga can't be reached: their computers get a while to take it from their mailbox first. */
  async heardOffline(m: MentionRef, peer: string): Promise<boolean> {
    const member = this.p.here.member(peer);
    if (!member || !this.agrees(m.user, member.id)) return false;
    this.p.later(() => void this.afterGrace(m, member).catch((e) => this.p.log(`factory mention: ${String(e)}`)), FACTORY_GRACE_MS);
    return true;
  }

  /**
   * Members' mailboxes: a mention another listener heard waits there too, and nobody else would take it
   * while its author's computers can't be reached (BLG-1774). Only members whose Slack account their
   * own Beluga told this factory.
   */
  async sweep(): Promise<void> {
    const roster = this.p.roster();
    if (!roster) return;
    for (const [user, peer] of Object.entries(this.p.known())) {
      const member = this.p.here.member(peer);
      if (!member) continue;
      try {
        const due = (await roster.waiting(user)).filter((w) => this.p.now() - Number(w.ts) * 1000 >= FACTORY_GRACE_MS);
        for (const w of due) await this.afterGrace(w.m, member);
      } catch (e) {
        // One member's mailbox that can't be read never holds up the others'.
        this.p.log(`mailbox: ${String(e)}`);
      }
    }
  }

  /** Still waiting in their mailbox: the factory takes it (or, asked for their Mac by name, offers itself). */
  async afterGrace(m: MentionRef, member: { readonly id: string; readonly name: string }): Promise<FactoryTake> {
    const roster = this.p.roster();
    if (!roster) return 'ignored';
    const w = (await roster.waiting(m.user)).find((x) => x.m.channel === m.channel && x.m.ts === m.ts);
    if (!w) return 'ignored';
    const took = await this.runOff(m, member);
    if (took === 'started' || took === 'followed' || took === 'already' || took === 'paused') await roster.took(w, this.p.here.name()).catch(() => undefined);
    return took;
  }

  /** None of the member's computers can be reached: run it here, unless they paused Slack, or it is for one of their computers. */
  private async runOff(m: MentionRef, member: { readonly id: string; readonly name: string }): Promise<FactoryTake> {
    const web = this.p.web();
    const app = this.p.app();
    if (!web || !app) return 'ignored';
    const v = await verify(web, m, { user: m.user, name: member.name }, app.botUser, this.p.now());
    if (!v) return 'ignored';
    const claim = claimOf(v.thread, m, app.botUser);
    if (claim.kind === 'moving' && claim.to === 'mine') return 'waiting';
    const prefs = this.p.prefs(member.id);
    if (claim.kind === 'none' && prefs?.pausedUntil && prefs.pausedUntil > this.p.now()) {
      if (!this.p.seenBefore(`paused:${mentionId(m)}`)) await this.p.paused(m, prefs.pausedUntil);
      return 'paused';
    }
    const ask = plainText(withoutMention(v.message.text, app.botUser));
    const where = whereMention({ ask, setting: 'mine', computers: (prefs?.computers ?? []).map((name) => ({ address: name, name, on: false })), factories: [{ id: this.p.here.id, name: this.p.here.name() }] });
    if (where.place.to === 'wait') {
      // "on my Mac" while every computer of theirs is off: it waits for one, and the factory offers itself.
      const name = esc(this.p.here.name());
      // Said once: the mailbox is looked at again while it waits.
      if (this.p.seenBefore(`off:${mentionId(m)}`)) return 'waiting';
      const text = `I can’t reach your computers, so this waits for them. Or run it on ${name} now.`;
      const blocks = withButtons(text, [moveButton(m, this.place, `Run on ${this.p.here.name()}`, true)]);
      await web.postEphemeral(m.channel, m.user, text, { ...(m.thread ? { thread: m.thread } : {}), blocks }).catch(() => undefined);
      return 'waiting';
    }
    return this.run(m, member, OFF_NOTE);
  }

  /** A click moved a mention here: the author must be a member. */
  async moved(m: MentionRef): Promise<FactoryTake> {
    const roster = this.p.roster();
    const peer = roster ? await roster.peerOf(m.user) : undefined;
    const member = peer ? this.p.here.member(peer) : undefined;
    if (!member || !this.agrees(m.user, member.id)) return this.notMember(m);
    return this.run(m, member);
  }

  /** Start (or follow up) the member's mention here. */
  /** `note`: why it runs here, said at the end of the started reply. */
  private async run(m: MentionRef, member: { readonly id: string; readonly name: string }, note?: string): Promise<FactoryTake> {
    const web = this.p.web();
    const app = this.p.app();
    if (!web || !app) return 'ignored';
    // Read from Slack first: a move here (its claim says so) starts once per click, past the first start's guard.
    const v = await verify(web, m, { user: m.user, name: member.name }, app.botUser, this.p.now());
    if (!v) return 'ignored';
    const claim = claimOf(v.thread, m, app.botUser);
    if (claim.kind === 'started' || (claim.kind === 'moving' && claim.to !== this.place)) return 'already';
    if (this.p.seenBefore(claim.kind === 'moving' ? `mv:${mentionId(m)}:${claim.msg.ts}` : `m:${mentionId(m)}`)) return 'already';
    const msg: SlackMsg = { channel: m.channel, ts: m.ts };
    this.p.heard(msg);
    const name = this.p.here.name();
    const factories = [{ id: this.p.here.id, name }];
    const work = this.p.work(msg);
    const outcome = await startHere(
      {
        ...work,
        // A follow-up is the member's own message too: their computer, their name to the agent.
        follow: (chat, text, ask) => runAsAsker({ kind: 'member', id: member.id, name: member.name }, () => work.follow(chat, text, ask)),
        web,
        app,
        me: { user: m.user, name: member.name },
        projects: () => [],
        channels: {},
        defaultProject: null,
        start: () => Promise.resolve(undefined),
        chat: (brief, ask, where) => this.p.here.start(member, brief, ask, msg, where),
        computer: name,
        address: this.place,
        ...(claim.kind === 'moving' ? { claimed: claim.msg } : {}),
        strip: (ask) => whereMention({ ask, setting: 'mine', computers: [], factories }).ask,
        ...(note ? { note } : {}),
        ...(this.p.here.queue ? { queue: this.p.here.queue } : {}),
      },
      m,
      v,
    );
    this.p.done(m, outcome);
    return outcome.state === 'started' || outcome.state === 'followed' ? outcome.state : outcome.state === 'waiting' ? 'waiting' : 'refused';
  }

  /** Not a member of this factory: only they hear how to join, and nothing starts. */
  private async notMember(m: MentionRef): Promise<FactoryTake> {
    const name = esc(this.p.here.name());
    const text = `Only members of ${name} run work there. Ask an admin of ${name} for an invite link, open it in Beluga to join, then mention me again.`;
    await this.p.web()?.postEphemeral(m.channel, m.user, text, m.thread ? { thread: m.thread } : {}).catch(() => undefined);
    return 'not-member';
  }
}
