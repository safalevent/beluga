import type { OutsideAsk } from '../../sentinel/outside.js';
import { botOf } from '../../sentinel/bot.js';
import type { Sentinel } from '../../sentinel/model.js';
import { SLACK_MAX_CONNECTIONS } from '../listen-policy.js';
import { WHALE_USER_SCOPES } from '../manifest.js';
import type { SlackAction } from '../model.js';
import { Reactions } from '../reactions.js';
import { toMrkdwn } from '../report.js';
import { SlackSocket, type SocketLike, type SocketState } from '../socket.js';
import { NOT_CONNECTED, SlackError, type SlackChannel, type SlackWeb } from '../web.js';
import { esc } from '../work.js';
import { type SlackApps } from './apps.js';
import { type Kept, OWN_WHALES, Shared, type Step, type WhaleApp, loadKept, merged, saveKept, secretsOf, sharedOf } from './kept.js';
import { slackName, whaleManifest } from './manifest.js';
import { type SlackWhales, type WhaleInSlack, type WhaleSlackState, SLACK_APPS_PAGE, appPage } from './model.js';
import { type Said, SaidIn, saidTo, talk } from './talk.js';
import { KEY_WORDS, isApproval, isGone, isKeyGone, isLater, maybeMade, whaleWords } from './words.js';

/**
 * Whales as Slack users of their own (docs/slack.md, Whales of their own). The team's @Beluga app
 * makes one small app per whale, installs it, and this Beluga hears it over Socket Mode. No server.
 *
 * Making one is a row of steps, each written down before the next: `creating`, `made`, (`approval`),
 * `on`. After a crash the computer that began goes on from the last one. Only `creating` can't be
 * gone on with by itself: Slack may have made the app or not and can't be asked, so it becomes
 * `unsure` and you look. That is why there are never two apps for one whale.
 */

/** Slack as this Beluga is connected to it now (service.ts). */
export interface SlackHere {
  readonly team: string;
  readonly botUser: string;
  readonly me?: { readonly user: string; readonly name: string };
  readonly web: SlackWeb;
  readonly paused: () => boolean;
  /** @Beluga may post under another name. */
  readonly postsAs: boolean;
  /** Who on the team has the key, as another Beluga said. */
  readonly whalesBy?: string;
}

export interface WhalePort {
  readonly get: (id: string) => Sentinel | undefined;
  /** It can be talked to in Slack, or not any more. Throws in words when this whale can't. */
  readonly reach: (id: string, on: boolean) => void;
  readonly hear: (ask: OutsideAsk) => Promise<string | undefined>;
  readonly took: (key: string) => boolean;
}

export interface WhaleSlackDeps {
  /** ~/.beluga/slack-whales.json (null: memory only). */
  readonly file: string | null;
  readonly slack: () => SlackHere | undefined;
  readonly whales: WhalePort;
  readonly web: (token: string) => SlackWeb;
  readonly apps: (token: string) => SlackApps;
  readonly picture: (s: Sentinel) => Uint8Array;
  readonly dispatch: (a: SlackAction) => void;
  /** To your other computers (`to`: one of them), and never to anyone else's. */
  readonly sendOwn: (channel: string, payload: unknown, to?: string) => void;
  /** Whether this computer is the one of yours that hears this whale. */
  readonly hearsHere: (id: string) => boolean;
  /** Another place may still talk for them (a factory): nothing is heard or said here until it said that it stopped. */
  readonly holds?: () => boolean;
  /** This answer goes out now: written down first. → whether it still may. */
  readonly posting?: (key: string, text: string) => boolean;
  /** Which whales it could hear changed (own-work tells the others). */
  readonly talks?: () => void;
  /** Said in the whale's own chat. */
  readonly tell: (id: string, text: string) => void;
  /** An admin let it in, or didn't. */
  readonly notify?: (id: string, title: string, body: string) => void;
  readonly connect?: (url: string) => SocketLike;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  readonly tickMs?: number;
}

interface Ear {
  readonly token: string;
  readonly socket: SlackSocket;
  state: SocketState;
  error?: string;
}

/** Marks what @Beluga posts for a whale, so a reply there finds it: its id, and its owner's Slack account. */
export const WHALE_POST = 'beluga_whale';
const TICK_MS = 30_000;
/** Messages of a channel looked through for a report that may be there already. */
const LOOK_BACK = 200;
/** How long until a step that Slack didn't take is tried again, and an admin's answer is looked for. */
export const AGAIN_MS = 10 * 60_000;
/** A computer of yours that began to make one and says nothing for this long won't. */
const LOST_MS = 5 * 60_000;

/** What Slack shows of a whale. */
export const lookKey = (s: Sentinel): string => {
  const b = botOf(s);
  return JSON.stringify([slackName(b.name), s.name.slice(0, 120), b.species, b.tint, b.wears ?? '']);
};

export class WhaleSlack {
  private kept: Kept;
  private readonly ears = new Map<string, Ear>();
  /** One thing at a time: Slack can file two requests when two installs go at once. */
  private line: Promise<unknown> = Promise.resolve();
  private readonly making = new Set<string>();
  private readonly out = new Set<string>();
  private readonly answering = new Set<string>();
  private readonly due = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private stopped = true;

  constructor(private readonly deps: WhaleSlackDeps) {
    this.kept = loadKept(deps.file);
  }

  start(): void {
    this.stopped = false;
    this.timer = setInterval(() => this.look(), this.deps.tickMs ?? TICK_MS);
    this.timer.unref?.();
    this.look();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    for (const e of this.ears.values()) e.socket.stop();
    this.ears.clear();
  }

  /** Other whales' apps from now on (on a factory: a member's, as their computer gave them). */
  use(kept: Kept): void {
    this.kept = kept;
    saveKept(this.deps.file, kept);
    this.changed();
  }

  /** What is kept, with its tokens: for the factory that talks for your whales (cover-talk.ts takes what it needs), never for a screen. */
  keeps = (): Kept => this.kept;
  secretValues = (): string[] => secretsOf(this.kept);
  /** Who has the key that adds whales, to say so to a teammate: a name, nothing more. */
  keyOf = (): string | undefined => this.kept.key?.name;
  /** The whales this computer could hear. */
  talkIds = (): string[] => Object.values(this.kept.apps).filter((a) => a.step === 'on' && this.deps.whales.get(a.id)?.outside?.apps.includes('slack')).map((a) => a.id);

  // ---- the key

  /** Once per workspace: the user token of the team's Beluga app. → whose it is. */
  async setup(token: string): Promise<{ readonly by: string }> {
    const t = token.trim();
    if (!/^xoxp-/.test(t)) throw new Error('The User OAuth Token starts with xoxp-');
    const here = this.connected();
    const web = this.deps.web(t);
    const who = await web.authTest().catch((e: unknown) => {
      throw new Error(isKeyGone(e) ? 'Slack didn’t accept that token' : whaleWords(e));
    });
    if (who.team !== here.team) throw new Error(`That token is for ${who.teamName || 'another workspace'}, not the one @Beluga is in`);
    const has = web.scopes();
    const lacks = has ? WHALE_USER_SCOPES.filter((s) => !has.includes(s)) : [];
    if (lacks.length) throw new Error(`That token can’t do this yet. Update the app with the new manifest, click Reinstall to Workspace, then copy the token again. Missing: ${lacks.join(', ')}`);
    const name = await here.web.userName(who.botUser).catch(() => 'You');
    this.save({ ...this.kept, keyAt: this.after(this.kept.keyAt), key: { team: who.team, user: who.botUser, name: name.slice(0, 120), token: t } });
    this.due.clear();
    this.keyBad = false;
    this.changed();
    return { by: name };
  }

  /** Forget the key. Whales that are there need it to be changed or taken out, so they go first. */
  forgetKey(): void {
    if (Object.values(this.kept.apps).some((a) => a.step !== 'gone' && a.step !== 'left')) throw new Error('Take your whales out of Slack first');
    this.save({ ...this.kept, keyAt: this.after(this.kept.keyAt), key: null });
    this.changed();
  }

  // ---- in and out

  /** Give a whale a Slack user, or go on where it stopped. Throws in words; when an admin is asked it just returns. */
  add(id: string): Promise<void> {
    return this.next(async () => {
      const s = this.its(id);
      const here = this.connected();
      if (!here.me) throw new Error('First send @Beluga a direct message in Slack, so your whale knows who you are');
      const key = this.kept.key;
      if (!key || key.team !== here.team) throw new Error('First add the key for whales in Settings › Connections › Slack');
      const was = this.kept.apps[id];
      const step = was && this.stepOf(was);
      if (was && step === 'on') return this.deps.whales.reach(id, true);
      if (was && (step === 'made' || step === 'approval')) return this.install(this.put(was, { by: this.kept.here }), s);
      if (step === 'creating') throw new Error('Another computer of yours is adding it right now');
      if (step === 'leaving') throw new Error('It is still being taken out of Slack. Try again in a moment');
      await this.create(s, here.me.name);
    });
  }

  /** Take it out of Slack: its app is deleted, its tokens forgotten. The whale goes on in Beluga. */
  remove(id: string): Promise<void> {
    const was = this.kept.apps[id];
    if (!was || was.step === 'gone') return Promise.resolve();
    // Said at once and written down, so it stays out whatever happens next.
    this.out.add(id);
    if (!this.making.has(id) && was.step !== 'left' && was.step !== 'unsure') this.put(was, { step: 'leaving', by: this.kept.here, problem: undefined });
    if (this.deps.whales.get(id)?.outside && !this.reportsTo(id)) this.deps.whales.reach(id, false);
    this.changed();
    return this.next(async () => {
      try {
        await this.leave(this.kept.apps[id]!);
      } finally {
        this.out.delete(id);
      }
    });
  }

  /** All of them, then the key: this Beluga leaves the workspace. */
  async leaveAll(): Promise<void> {
    for (const a of Object.values(this.kept.apps)) await this.remove(a.id).catch((e: unknown) => this.log(String(e)));
    for (const id of Object.keys(this.kept.reports)) this.setReports(id, null);
    this.save({ ...this.kept, keyAt: this.after(this.kept.keyAt), key: null });
    this.changed();
  }

  /** The whale was deleted here. */
  gone(id: string): void {
    if (this.reportsTo(id)) this.setReports(id, null);
    void this.remove(id).catch((e: unknown) => this.log(String(e)));
  }

  private async create(s: Sentinel, owner: string): Promise<void> {
    const apps = this.keyApps();
    // Slack answers and the key is good: what fails after this line is about the app.
    await apps.authTest().catch((e: unknown) => this.refused(e));
    this.making.add(s.id);
    const begun = this.put({ id: s.id, at: 0, by: this.kept.here, team: this.kept.key!.team, step: 'creating', name: slackName(botOf(s).name) }, {});
    try {
      const made = await apps.create(whaleManifest({ name: botOf(s).name, job: s.name }, owner));
      const next = this.put(begun, { ...made, step: 'made', look: lookKey(s) });
      if (next.step === 'made') await this.install(next, s);
    } catch (e) {
      const now = this.kept.apps[s.id];
      if (now?.step === 'creating') {
        if (maybeMade(e)) this.put(now, { step: 'unsure' });
        else this.forget(s.id);
      }
      throw e instanceof SlackError ? new Error(this.kept.apps[s.id]?.step === 'unsure' ? unsureWords(begun.name) : this.said(e)) : e;
    } finally {
      this.making.delete(s.id);
      this.changed();
    }
  }

  /** Its picture, its install, its connection, its hello. Safe to come back to at any point. */
  private async install(app: WhaleApp, s: Sentinel): Promise<void> {
    const apps = this.keyApps();
    let a = app;
    const out = (): boolean => this.out.has(a.id);
    try {
      if (a.icon !== a.look) {
        // A whale without its picture is still one: the picture is tried again with its look.
        await apps.icon(a.appId!, this.deps.picture(s)).then(
          () => (a = this.put(a, { icon: a.look })),
          (e: unknown) => this.log(`icon: ${String(e)}`),
        );
      }
      if (out()) return;
      const got = await apps.install(a.appId!, `${a.name} is a small helper of its owner in Beluga. It answers when it is mentioned, and in direct messages.`);
      const [botToken, appToken] = [got.botToken ?? a.botToken, got.appToken ?? a.appToken];
      if (!botToken || !appToken) throw new SlackError('installation_failed', 'Slack installed it without its keys');
      a = this.put(a, { botToken, appToken, ...(out() ? {} : { problem: undefined, url: undefined }) });
      if (out()) return;
      const { botUser } = await this.deps.web(botToken).authTest();
      if (out()) return;
      const waited = a.step === 'approval';
      this.deps.whales.reach(a.id, true);
      a = this.put(a, { step: 'on', botUser });
      this.due.delete(a.id);
      this.changed();
      await this.hello(a, s);
      if (waited) this.deps.notify?.(a.id, `${a.name} is in Slack now`, 'Your Slack admin said yes. Invite it to a channel, or write to it there.');
    } catch (e) {
      if (out()) return;
      await this.notInstalled(a, e);
    }
  }

  /** An install that didn't go through: wait for an admin, try again later, or take back what was made. */
  private async notInstalled(a: WhaleApp, e: unknown): Promise<void> {
    this.due.set(a.id, this.now() + AGAIN_MS);
    if (isApproval(e)) {
      const url = e instanceof SlackError && e.code !== 'app_approval_request_pending' ? e.authorizeUrl : undefined;
      this.put(a, { step: 'approval', problem: undefined, url });
      return this.changed();
    }
    const why = this.said(e);
    if (isLater(e) || isKeyGone(e) || !(e instanceof SlackError)) {
      this.put(a, { problem: why });
      this.changed();
      throw new Error(why);
    }
    const waited = a.step === 'approval';
    await this.leave(this.put(a, { step: 'leaving' }));
    if (waited) this.deps.notify?.(a.id, `${a.name} can’t join Slack`, why);
    throw new Error(why);
  }

  /** Delete its app. When Slack won't, uninstall it and say what is left. */
  private async leave(a: WhaleApp): Promise<void> {
    if (!a.appId) return this.forget(a.id);
    const page = appPage(a.appId);
    try {
      if (!this.kept.key || this.kept.key.team !== a.team) throw new SlackError('token_revoked', KEY_WORDS);
      await this.keyApps().remove(a.appId);
      return this.forget(a.id);
    } catch (e) {
      // Left before, and you say you are done with it.
      if (isGone(e) || a.step === 'left') return this.forget(a.id);
      this.said(e);
      if (isLater(e)) {
        this.due.set(a.id, this.now() + AGAIN_MS);
        this.put(a, { step: 'leaving', problem: 'Slack doesn’t answer. Beluga tries again by itself.' });
        return this.changed();
      }
      const quiet = a.botToken && a.clientId && a.clientSecret ? await this.deps.apps(a.botToken).uninstall(a.clientId, a.clientSecret).then(() => true, () => false) : false;
      const { botToken: _b, appToken: _a, clientSecret: _s, clientId: _c, ...rest } = a;
      this.put(rest, { step: 'left', url: page, problem: `${quiet ? 'It left your workspace, but its app is still listed in Slack.' : 'Its app is still in Slack.'} Open the app there, then click Delete App.` });
      this.changed();
    }
  }

  private async hello(a: WhaleApp, s: Sentinel): Promise<void> {
    const me = this.deps.slack()?.me;
    if (a.greeted || !me || !a.botToken) return;
    // Kept first: a crash here loses the hello, it never says it twice.
    this.put(a, { greeted: true });
    const web = this.deps.web(a.botToken);
    const name = esc(a.name);
    const text = `Hello, I’m ${name}, your whale from Beluga. My job is “${esc(s.name)}”.\nWrite to me here, or invite me to a channel (\`/invite @${name}\`) and mention me there. ${this.deps.whales.get(a.id)?.outside?.others === false ? 'I answer only you.' : 'You can ask me for things. Others can ask what I found.'}`;
    await web.openIm(me.user).then((dm) => web.post(dm, text)).catch((e: unknown) => this.log(`hello: ${String(e)}`));
  }

  // ---- reports

  reportsTo = (id: string): { readonly id: string; readonly name: string } | undefined => this.kept.reports[id]?.channel ?? undefined;

  /** The channels it can post in: where it is itself, and where @Beluga is. */
  async channels(id: string): Promise<Array<{ id: string; name: string; private: boolean }>> {
    const here = this.connected();
    const own = this.ownWeb(id);
    const lists = await Promise.all([own?.channels() ?? [], here.web.channels()]);
    const all = new Map<string, SlackChannel>(lists.flat().map((c) => [c.id, c]));
    return [...all.values()].map((c) => ({ id: c.id, name: c.name ?? c.id, private: Boolean(c.is_private) })).sort((x, y) => x.name.localeCompare(y.name));
  }

  setReports(id: string, channel: { readonly id: string; readonly name: string } | null): void {
    // A reply under a report may go to it too, also when @Beluga posted it.
    if (this.deps.whales.get(id) && (channel || this.kept.apps[id]?.step !== 'on')) this.deps.whales.reach(id, channel !== null);
    this.save({ ...this.kept, reports: { ...this.kept.reports, [id]: { at: this.after(this.kept.reports[id]?.at), channel } } });
    this.changed();
  }

  /**
   * One of its reports, cleaned already, to its channel: as itself where it is, else as @Beluga under its
   * name. `run` goes with it, so it is found again (reported). → false: it goes to no channel. Throws
   * what Slack said (report-box.ts tries again, or tells).
   */
  async report(id: string, text: string, run?: string): Promise<boolean> {
    const to = this.reportsTo(id);
    const here = this.deps.slack();
    const s = this.deps.whales.get(id);
    if (!to || !s) return false;
    if (!here) throw new SlackError(NOT_CONNECTED, 'Slack isn’t connected here now');
    const own = this.ownWeb(id);
    const said = toMrkdwn(text);
    const metadata = { event_type: WHALE_POST, event_payload: { whale: id, ...(here.me ? { owner: here.me.user } : {}), ...(run ? { run } : {}) } };
    if (own) {
      try {
        await own.post(to.id, said, { metadata });
        return true;
      } catch (e) {
        if (!notInThere(e)) throw e;
      }
    }
    const name = slackName(botOf(s).name);
    await here.web.post(to.id, here.postsAs ? said : `*${esc(name)}*\n${said}`, { metadata, ...(here.postsAs ? { username: name } : {}) });
    return true;
  }

  /** Whether a run's report is in its channel, posted after `since`. Undefined: that can't be told. */
  async reported(id: string, run: string, since: number): Promise<boolean | undefined> {
    const to = this.reportsTo(id);
    const here = this.deps.slack();
    if (!to) return false;
    if (!here) throw new SlackError(NOT_CONNECTED, 'Slack isn’t connected here now');
    const own = this.ownWeb(id);
    const read = async (web: SlackWeb) => web.history(to.id, LOOK_BACK);
    const messages = await (own ? read(own).catch((e: unknown) => (notInThere(e) ? read(here.web) : Promise.reject(e))) : read(here.web)).catch((e: unknown) => {
      // Slack answered, and doesn't let it look.
      if (e instanceof SlackError && !['unreachable', 'ratelimited', 'bad_answer'].includes(e.code)) return undefined;
      throw e;
    });
    if (!messages) return undefined;
    if (messages.some((m) => m.metadata?.event_type === WHALE_POST && m.metadata.event_payload['run'] === run)) return true;
    // A busy channel: it may be further back than was looked.
    return messages.length < LOOK_BACK || Number(messages.at(-1)!.ts) * 1000 < since ? false : undefined;
  }

  /** Slack doesn't take its reports: its owner reads why in its chat. */
  reportRefused(id: string, e: unknown): void {
    const to = this.reportsTo(id);
    if (to) this.deps.tell(id, `My report didn’t reach #${to.name} in Slack: ${e instanceof Error ? e.message : String(e)}`);
  }

  /** Answer something said while another place talked for this computer (`to`: talk.ts), in its thread. */
  async answerThere(id: string, to: unknown, text: string): Promise<void> {
    const m = SaidIn.parse(to);
    const here = this.deps.slack();
    const web = this.ownWeb(id) ?? here?.web;
    if (!web) throw new SlackError(NOT_CONNECTED, 'Slack isn’t connected here now');
    await web.post(m.channel, toMrkdwn(text), { thread: m.thread ?? m.ts });
  }

  /** A mention of @Beluga under one of this whale's reports is for the whale. */
  async asked(id: string, m: Said): Promise<void> {
    const here = this.deps.slack();
    if (here) await this.answer(here, here.web, here.botUser, id, m);
  }

  // ---- hearing

  private async answer(here: SlackHere, web: SlackWeb, botUser: string, id: string, m: Said): Promise<void> {
    // Slack can send one twice at the same moment: the second is dropped before it touches the first one's reaction.
    const key = `${id}:${m.channel}:${m.ts}`;
    if (this.answering.has(key)) return;
    this.answering.add(key);
    await talk({ web, botUser, team: here.team, me: here.me?.user, reactions: new Reactions(() => web, (l) => this.log(l)), took: this.deps.whales.took, hear: this.deps.whales.hear, paused: here.paused, ...(this.deps.posting ? { posting: this.deps.posting } : {}), log: (l) => this.log(l) }, id, m).finally(() => this.answering.delete(key));
  }

  /** Open a connection for each whale this computer hears, and close the others. */
  private listen(): void {
    const here = this.deps.slack();
    const wanted = new Map(this.stopped || !here || this.deps.holds?.() ? [] : this.talkIds().flatMap((id) => {
      const a = this.kept.apps[id]!;
      return a.team === here.team && a.appToken && a.botToken && a.botUser && this.deps.hearsHere(id) ? [[id, a] as const] : [];
    }));
    for (const [id, ear] of this.ears) {
      if (wanted.get(id)?.appToken === ear.token) continue;
      ear.socket.stop();
      this.ears.delete(id);
    }
    for (const [id, a] of wanted) if (!this.ears.has(id)) this.open(id, a);
  }

  private open(id: string, a: WhaleApp): void {
    const app = this.deps.web(a.appToken!);
    const web = this.deps.web(a.botToken!);
    const socket = new SlackSocket({
      open: () => app.connectionsOpen(),
      onEvent: (p) => {
        const here = this.deps.slack();
        const said = saidTo(p, a.team, a.botUser!);
        if (here && said) void this.answer(here, web, a.botUser!, id, said).catch((e: unknown) => this.log(`whale ${id}: ${String(e)}`));
      },
      onState: (state, info) => {
        const ear = this.ears.get(id);
        if (!ear) return;
        ear.state = state;
        ear.error = info.error;
        this.publish();
      },
      // One of your computers holds it (hearsHere): never the count that the team's listeners go by.
      wanted: () => SLACK_MAX_CONNECTIONS,
      kind: () => 'server',
      ...(this.deps.connect ? { connect: this.deps.connect } : {}),
    });
    this.ears.set(id, { token: a.appToken!, socket, state: 'connecting' });
    socket.start();
  }

  // ---- going on by itself

  /** Every half minute: who hears whom, what stopped half way, and what a whale looks like now. */
  look(): void {
    if (this.stopped) return;
    this.listen();
    if (this.deps.slack()) {
      for (const a of Object.values(this.kept.apps)) if (this.isDue(a.id)) this.goOn(a);
      for (const appId of this.kept.extra) if (this.kept.key && this.isDue(appId)) this.dropExtra(appId);
    }
    this.publish();
  }

  private isDue(id: string): boolean {
    return (this.due.get(id) ?? 0) <= this.now();
  }

  private goOn(a: WhaleApp): void {
    if (this.making.has(a.id) || this.out.has(a.id)) return;
    const mine = a.by === this.kept.here;
    const s = this.deps.whales.get(a.id);
    const go = (step: (now: WhaleApp) => Promise<void>): void => {
      this.due.set(a.id, this.now() + AGAIN_MS);
      void this.next(async () => {
        const now = this.kept.apps[a.id];
        if (now && now.at === a.at && !this.out.has(a.id)) await step(now);
      }).catch((e: unknown) => this.log(`${a.step}: ${e instanceof Error ? e.message : String(e)}`));
    };
    if (mine && a.step === 'leaving') go((now) => this.leave(now));
    else if (!s) return;
    else if (mine && this.kept.key && (a.step === 'made' || a.step === 'approval')) go((now) => this.install(now, s));
    else if (a.step === 'on' && this.kept.key && this.ears.has(a.id) && (a.look !== lookKey(s) || a.icon !== a.look)) go((now) => this.dress(now, s));
  }

  /** It was renamed, or looks different: its Slack user follows. */
  private async dress(a: WhaleApp, s: Sentinel): Promise<void> {
    const apps = this.keyApps();
    const look = lookKey(s);
    let now = a;
    if (a.look !== look) {
      const again = await apps.change(a.appId!, whaleManifest({ name: botOf(s).name, job: s.name }, this.deps.slack()?.me?.name ?? 'someone'));
      now = this.put(a, { look, name: slackName(botOf(s).name) });
      if (again) await apps.install(a.appId!, `${now.name} changed.`);
    }
    await apps.icon(a.appId!, this.deps.picture(s));
    this.put(now, { icon: look });
    this.due.delete(a.id);
    this.changed();
  }

  private dropExtra(appId: string): void {
    this.due.set(appId, this.now() + AGAIN_MS);
    void this.next(async () => {
      await this.keyApps().remove(appId).catch((e: unknown) => {
        if (!isGone(e)) throw e;
      });
      this.save({ ...this.kept, extra: this.kept.extra.filter((x) => x !== appId) }, false);
    }).catch((e: unknown) => this.log(`extra app: ${String(e)}`));
  }

  // ---- your other computers

  /** A message from another computer of yours. → whether it was this. */
  heardOwn(channel: string, payload: unknown): boolean {
    if (channel !== OWN_WHALES) return false;
    const p = Shared.safeParse(payload);
    if (!p.success) return true;
    this.save(merged(this.kept, p.data, this.now()), false);
    this.changed();
    return true;
  }

  /** One of them came online: it hears what this one keeps. */
  sibling(address: string): void {
    if (this.kept.keyAt || Object.keys(this.kept.apps).length || Object.keys(this.kept.reports).length) this.deps.sendOwn(OWN_WHALES, sharedOf(this.kept), address);
  }

  // ---- small parts

  /** The team's app, a whale or who hears it changed. */
  changed(): void {
    this.deps.talks?.();
    this.listen();
    this.publish();
  }

  private next<T>(step: () => Promise<T>): Promise<T> {
    const run = this.line.then(step);
    this.line = run.catch(() => undefined);
    return run;
  }

  private its(id: string): Sentinel {
    const s = this.deps.whales.get(id);
    if (!s) throw new Error('That whale isn’t here any more');
    if (s.friend) throw new Error(`${s.friend.name} shares it with you: only they can take it to Slack`);
    if (s.from || s.askedBy || s.team) throw new Error('A whale on a factory can’t have a Slack user yet. Move it to your computer first');
    return s;
  }

  private connected(): SlackHere {
    const here = this.deps.slack();
    if (!here) throw new Error('Connect Slack first, in Settings › Connections › Slack');
    return here;
  }

  private keyApps(): SlackApps {
    if (!this.kept.key) throw new SlackError('token_revoked', KEY_WORDS);
    return this.deps.apps(this.kept.key.token);
  }

  private ownWeb(id: string): SlackWeb | undefined {
    const a = this.kept.apps[id];
    return a?.step === 'on' && a.botToken && a.team === this.deps.slack()?.team ? this.deps.web(a.botToken) : undefined;
  }

  /** What Slack's refusal means, in words. That the key is no good is kept for the screens too. */
  private said(e: unknown): string {
    this.keyBad = isKeyGone(e);
    return whaleWords(e);
  }
  private keyBad = false;
  private shown = '';

  private refused(e: unknown): never {
    throw new Error(this.said(e));
  }

  private stepOf(a: WhaleApp): Step {
    if (a.step !== 'creating' || this.making.has(a.id)) return a.step;
    return a.by === this.kept.here || this.now() - a.at > LOST_MS ? 'unsure' : 'creating';
  }

  private put(a: WhaleApp, patch: { readonly [K in keyof WhaleApp]?: WhaleApp[K] | undefined }): WhaleApp {
    // Taken out while something was under way: whatever that wrote, it leaves.
    const leaves = this.out.has(a.id) && (patch.step ?? a.step) !== 'left' ? { step: 'leaving' as const } : {};
    const next = Object.fromEntries(Object.entries({ ...a, ...patch, ...leaves, at: this.after(this.kept.apps[a.id]?.at) }).filter(([, v]) => v !== undefined)) as WhaleApp;
    this.save({ ...this.kept, apps: { ...this.kept.apps, [a.id]: next } });
    this.publish();
    return next;
  }

  private forget(id: string): void {
    const { team } = this.kept.apps[id]!;
    this.due.delete(id);
    this.save({ ...this.kept, apps: { ...this.kept.apps, [id]: { id, at: this.after(this.kept.apps[id]?.at), by: this.kept.here, team, step: 'gone', name: '' } } });
    this.changed();
  }

  private save(kept: Kept, tell = true): void {
    this.kept = kept;
    saveKept(this.deps.file, kept);
    if (tell) this.deps.sendOwn(OWN_WHALES, sharedOf(kept));
  }

  private get now(): () => number {
    return this.deps.now ?? Date.now;
  }

  /** Later than `at`, also when a clock runs behind. */
  private after(at = 0): number {
    return Math.max(this.now(), at + 1);
  }

  private publish(): void {
    const here = this.deps.slack();
    const { key } = this.kept;
    const ready = Boolean(here && key && key.team === here.team);
    const each = Object.fromEntries(Object.values(this.kept.apps).flatMap((a) => (this.viewOf(a) ? [[a.id, this.viewOf(a)!]] : [])));
    const reports = Object.fromEntries(Object.entries(this.kept.reports).flatMap(([id, r]) => (r.channel ? [[id, r.channel]] : [])));
    const by = ready ? key!.name : here?.whalesBy;
    const whales: SlackWhales = { ready, ...(by ? { by } : {}), ...(here?.postsAs ? { appReady: true } : {}), ...(ready && this.keyBad ? { problem: KEY_WORDS } : {}), each, reports };
    const text = JSON.stringify(whales);
    if (text === this.shown) return;
    this.shown = text;
    this.deps.dispatch({ type: 'slack_whales', whales });
  }

  private viewOf(a: WhaleApp): WhaleInSlack | undefined {
    const step = this.stepOf(a);
    if (step === 'gone') return undefined;
    const ear = this.ears.get(a.id);
    const state: WhaleSlackState = step === 'creating' || step === 'made' ? 'adding' : step;
    const problem = step === 'unsure' ? unsureWords(a.name) : step === 'on' ? (ear?.state === 'error' ? ear.error : undefined) : a.problem;
    const url = step === 'unsure' ? SLACK_APPS_PAGE : step === 'on' ? (a.appId ? appPage(a.appId) : undefined) : a.url;
    return {
      state,
      name: a.name,
      ...(problem ? { problem } : {}),
      ...(url ? { url } : {}),
      ...(step === 'on' && a.appId ? { dm: `https://slack.com/app_redirect?app=${a.appId}&team=${a.team}` } : {}),
      ...(step === 'on' && ear ? { hears: ear.state === 'listening' || ear.state === 'connecting' } : {}),
    };
  }

  private log(line: string): void {
    (this.deps.log ?? ((l: string) => console.warn(`[slack] ${l}`)))(line);
  }
}

const notInThere = (e: unknown): boolean => e instanceof SlackError && (e.code === 'not_in_channel' || e.code === 'channel_not_found');
const unsureWords = (name: string): string => `Beluga didn’t hear back from Slack, so there may be an app called “${name}” there. Look in your Slack apps and delete it if it is there. Then try again.`;
