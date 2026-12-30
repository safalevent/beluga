import { z } from 'zod';
import type { GhRunner, GitHubRepo } from '../../workspaces/github.js';
import { linearKeyProblem } from '../../shared/tracker-keys.js';
import { botOf } from '../sentinel/bot.js';
import type { Sentinel } from '../sentinel/model.js';
import { type OutsideAsk, OutsideRefusal } from '../sentinel/outside.js';
import type { BotDeps } from './bots.js';
import { type Connector, type ConnectorDeps, type Heard, OutsideError, type WebFetch, said } from './connector.js';
import { DiscordConnector, discordInvite, whoOnDiscord } from './discord.js';
import type { GatewayDeps } from './discord-gateway.js';
import { LAST_KEPT, type OutsideSaved, PLACES_KEPT, type SavedBot, type SavedRepo, SharedOutside, TAKEN_KEPT, atOf, loadOutside, mergedOutside, repoKey, saveOutside, sharedOutside } from './files.js';
import { GitHubConnector, isPublic, whoOnGitHub } from './github.js';
import { LinearConnector, whoOnLinear } from './linear.js';
import { CONNECTED_APPS, type ConnectedApp, type OutsideAppView, type OutsideLink, type OutsideView, type OwnerCode, type RepoAnswer, canGoOutside } from './model.js';
import { OwnerCodes } from './owner-code.js';
import { TELEGRAM_TOKEN, TelegramConnector, whoOnTelegram } from './telegram.js';
import { whaleMeant, whoIsHere } from './words.js';

/**
 * The connectors together (docs/outside.md): which run now, whose message goes to which whale, and
 * the answer back. Each one runs only while it is connected and a whale is let there. The rule about
 * whose words count is the pod's (core/sentinel/outside.ts); here is only who wrote them.
 */

/** Your computers tell each other which accounts they listen with, so one of them does. */
export const HERE = 'outside.here';
/** What is connected, and how far it was read: the same on all your computers (files.ts mergedOutside). */
export const KEYS = 'outside.keys';
const repoAccount = (r: Pick<SavedRepo, 'owner' | 'repo'>): string => `github:${r.owner}/${r.repo}`.toLowerCase();
const HereMsg = z.object({ listens: z.array(z.string().max(250)).max(40) });

/** Of what was taken before, what goes along with each new one. */
const TAKEN_TOLD = 20;
/** Messages that came while this computer may not talk yet. */
const WAITING_MAX = 100;
const HOLD_LOOK_MS = 2_000;
/** Whether gh is still signed in as you is asked again after this. */
const GH_AGAIN_MS = 10 * 60_000;
const GH_SOON_MS = 60_000;
const REPOS_MAX = 20;
/** Posts to people who aren't you, in one conversation in an hour. */
const OTHERS_POSTS = 30;
const HOUR = 3_600_000;

type BotApp = 'discord' | 'telegram';

/** How far another place read, and what it took, with this computer's own connections. */
export interface ReadThere {
  readonly taken: readonly string[];
  readonly last: Readonly<Record<string, string>>;
  readonly repos?: ReadonlyArray<{ readonly key: string; readonly issues?: number | undefined; readonly pulls?: number | undefined }> | undefined;
  readonly linear?: number | undefined;
  readonly discord?: readonly string[] | undefined;
  readonly telegram?: { readonly offset?: number | undefined; readonly places: readonly string[] } | undefined;
}
/** Two computers' clocks may differ by this much. */
const SKEW_MS = 5 * 60_000;

export interface OutsideServiceDeps {
  /** ~/.beluga/outside.json (null: memory only). */
  readonly file: string | null;
  readonly now?: () => number;
  readonly dispatch: (outside: OutsideView) => void;
  readonly whales: () => readonly Sentinel[];
  readonly hear: (ask: OutsideAsk) => Promise<string | undefined>;
  readonly gh: GhRunner;
  readonly repoOf: (projectId: string) => Promise<GitHubRepo | undefined>;
  readonly fetch: WebFetch;
  /** The key a tasks board syncs with. */
  readonly boardKey?: () => string | undefined;
  readonly linearBase?: string;
  readonly connect?: GatewayDeps['connect'];
  /** Your other computers: this one's address, and a word to them all (or to one). */
  readonly own?: () => { readonly address: string; send(channel: string, payload: unknown, to?: string): void } | undefined;
  readonly log?: (line: string) => void;
  /** Another place may still talk for these whales (a factory, factory/talk-home.ts): nothing is heard or posted here until it said that it stopped. */
  readonly holds?: () => boolean;
  /** Another place may have answered the same message: looked at before each answer. */
  readonly twice?: () => boolean;
  /** This answer goes out now: written down first. → whether it still may. */
  readonly posting?: (ask: Pick<OutsideAsk, 'app' | 'key'>, text: string) => boolean;
  /** The demo: nothing is asked of anyone, every sign-in is a pretend one. */
  readonly pretend?: boolean;
}

interface LateAnswer {
  readonly app: ConnectedApp;
  readonly to: unknown;
  readonly text: string;
  readonly whale: string | undefined;
}

interface Running {
  readonly connector?: Connector;
  readonly link: OutsideLink;
  readonly error?: string;
}

/** What a connector runs on: another one of these, and it starts again. */
const signInOf = (s: OutsideSaved, app: ConnectedApp): string => {
  const x = s[app];
  return !x ? '' : 'bot' in x ? x.token : 'key' in x ? `${x.key} ${x.me.id}` : x.me.id;
};

const isBot = (app: ConnectedApp): app is BotApp => app === 'discord' || app === 'telegram';

export class OutsideService {
  private saved: OutsideSaved;
  private readonly running = new Map<ConnectedApp, Running>();
  private readonly troubles = new Map<string, string>();
  private readonly codes: OwnerCodes;
  private readonly theirs = new Map<string, readonly string[]>();
  private readonly posted = new Map<string, readonly number[]>();
  private codeTimer?: ReturnType<typeof setTimeout>;
  private holdTimer?: ReturnType<typeof setTimeout>;
  private waiting: ReadonlyArray<{ readonly app: ConnectedApp; readonly heard: Heard }> = [];
  /** Who gh is signed in as here ('' nobody), as last asked. */
  private ghAs?: { readonly id: string; readonly at: number };
  private ghAsking = false;
  private late: readonly LateAnswer[] = [];
  private ghTimer?: ReturnType<typeof setTimeout>;
  private started = false;
  private shown = '';
  private told = '';

  constructor(private readonly deps: OutsideServiceDeps) {
    this.saved = loadOutside(deps.file);
    this.codes = new OwnerCodes(() => this.now());
  }

  private now = (): number => this.deps.now?.() ?? Date.now();

  start(): void {
    this.started = true;
    this.refresh();
  }

  stop(): void {
    this.started = false;
    clearTimeout(this.codeTimer);
    clearTimeout(this.holdTimer);
    clearTimeout(this.ghTimer);
    this.waiting = [];
    for (const app of CONNECTED_APPS) this.halt(app);
  }

  /** Other connections from now on (on a factory: a member's, as their computer gave them). */
  use(saved: OutsideSaved): void {
    const was = this.saved;
    this.saved = saved;
    saveOutside(this.deps.file, saved);
    for (const app of CONNECTED_APPS) if (signInOf(was, app) !== signInOf(saved, app)) this.halt(app);
    this.refresh();
  }

  /** Whether gh is known to be somebody else's here. */
  notMyGh = (): boolean => this.ghAs !== undefined && this.ghAs.id !== this.saved.github?.me.id;

  /** What is kept, with its tokens: for the factory that talks for your whales, never for a screen. */
  kept = (): OutsideSaved => this.saved;

  /** Every token here: masked wherever text leaves this computer. */
  secretValues(): string[] {
    const { linear, discord, telegram } = this.saved;
    return [linear?.key, discord?.token, telegram?.token].filter((x): x is string => Boolean(x));
  }

  // ---- connecting

  async connect(app: ConnectedApp, key?: string): Promise<{ readonly as: string }> {
    const token = key?.trim();
    const made = await this.signIn(app, token);
    this.halt(app);
    if (app === 'github' && made.saved.github) this.ghAs = { id: made.saved.github.me.id, at: this.now() };
    this.save(made.saved, app);
    this.refresh();
    return { as: made.as };
  }

  private async signIn(app: ConnectedApp, token: string | undefined): Promise<{ readonly as: string; readonly saved: Partial<OutsideSaved> }> {
    const { gh, fetch, linearBase: base, pretend } = this.deps;
    switch (app) {
      case 'github': {
        const me = pretend ? { id: '1', name: 'you' } : await whoOnGitHub(gh);
        // Another account than before: the repositories were picked as someone else.
        const repos = this.saved.github?.me.id === me.id ? this.saved.github.repos : [];
        return { as: me.name, saved: { github: { me, repos } } };
      }
      case 'linear': {
        const use = token || this.deps.boardKey?.() || '';
        const problem = pretend ? undefined : linearKeyProblem(use);
        if (problem) throw new OutsideError(problem);
        const { workspace, ...me } = pretend ? { id: '1', name: 'you', workspace: 'Acme' } : await whoOnLinear({ fetch, key: use, ...(base ? { base } : {}) });
        return { as: me.name, saved: { linear: { key: use || 'pretend', me, ...(workspace ? { workspace } : {}) } } };
      }
      case 'discord': {
        if (!token) throw new OutsideError('Paste the bot’s token');
        const bot = pretend ? { id: '1', name: 'pod' } : await whoOnDiscord({ fetch, token });
        return { as: bot.name, saved: { discord: this.botWith('discord', token, bot) } };
      }
      case 'telegram': {
        if (!token) throw new OutsideError('Paste the bot’s token');
        if (!pretend && !TELEGRAM_TOKEN.test(token)) throw new OutsideError('That doesn’t look like a whole token: copy it again');
        const bot = pretend ? { id: '1', name: 'your_pod_bot' } : await whoOnTelegram({ fetch, token });
        return { as: bot.name, saved: { telegram: this.botWith('telegram', token, bot) } };
      }
    }
  }

  /** The same bot with a new token keeps who you are there. */
  private botWith(app: BotApp, token: string, bot: SavedBot['bot']): SavedBot {
    const was = this.saved[app];
    return was?.bot.id === bot.id ? { ...was, token, bot } : { token, bot, places: [] };
  }

  disconnect(app: ConnectedApp): void {
    this.halt(app);
    this.codes.end(app);
    this.save({ [app]: undefined }, app);
    this.refresh();
  }

  /** A code that links your account there. The page shows it; it never enters the state. */
  ownerCode(app: BotApp): OwnerCode {
    const bot = this.saved[app];
    if (!bot) throw new Error('Connect the bot first');
    const { code, until } = this.codes.make(app);
    // It listens for the code, also when no whale is let there yet; and not for longer.
    clearTimeout(this.codeTimer);
    this.codeTimer = setTimeout(() => this.refresh(), until - this.now() + 1_000);
    this.codeTimer.unref?.();
    this.refresh();
    return { code, until, ...(app === 'telegram' ? { link: `https://t.me/${bot.bot.name}?start=${code}` } : {}) };
  }

  /** Listen in a project's repository, or not (then also by its name: its project may be on another computer of yours). A public one asks once first (`agreed`). */
  async setRepo(projectId: string, on: boolean, agreed: boolean): Promise<RepoAnswer> {
    const github = this.saved.github;
    if (!github) return { ok: false, error: 'Connect GitHub first' };
    if (!on) {
      const its = await this.deps.repoOf(projectId).catch(() => undefined);
      const off = (r: SavedRepo): boolean => `${r.owner}/${r.repo}` === projectId || (its ? repoKey(its) === repoKey(r) : r.projectId === projectId);
      const now = this.saved.github ?? github;
      for (const r of now.repos.filter(off)) this.troubles.delete(repoKey(r));
      this.save({ github: { ...now, repos: now.repos.filter((r) => !off(r)) } }, 'github');
      this.refresh();
      return { ok: true };
    }
    if (github.repos.length >= REPOS_MAX) return { ok: false, error: `Whales listen in ${REPOS_MAX} repositories at most` };
    const repo = await this.deps.repoOf(projectId);
    if (!repo) return { ok: false, error: 'This project isn’t on GitHub' };
    const key = repoKey(repo);
    if (github.repos.some((r) => repoKey(r) === key)) return { ok: true };
    // Your user id is another one on each GitHub.
    if (repo.host !== 'github.com') return { ok: false, error: 'Only repositories on github.com, for now' };
    const open = this.deps.pretend ? false : await isPublic(this.deps.gh, repo);
    if (open && !agreed) return { ok: false, public: true, name: `${repo.owner}/${repo.repo}` };
    const next: SavedRepo = { projectId, host: repo.host, owner: repo.owner, repo: repo.repo, ...(open ? { public: true } : {}) };
    // Read again: something may have changed while GitHub was asked.
    const now = this.saved.github;
    if (!now) return { ok: false, error: 'Connect GitHub first' };
    this.troubles.delete(key);
    this.save({ github: { ...now, repos: [...now.repos.filter((r) => repoKey(r) !== key), next] } }, 'github');
    this.refresh();
    return { ok: true };
  }

  // ---- your other computers

  heardOwn(from: string, channel: string, payload: unknown): void {
    if (channel === KEYS) return this.heardKeys(payload);
    if (channel !== HERE) return;
    const m = HereMsg.safeParse(payload);
    if (!m.success) return;
    this.theirs.set(from, m.data.listens);
    this.refresh();
  }

  /** Another computer of yours connected something, or read on. */
  private heardKeys(payload: unknown): void {
    const theirs = SharedOutside.safeParse(payload);
    if (!theirs.success) return;
    const was = this.saved;
    this.saved = { ...mergedOutside(was, theirs.data), others: true };
    saveOutside(this.deps.file, this.saved);
    // On another account or token from now on: what runs is on the old one.
    for (const app of CONNECTED_APPS) if (signInOf(was, app) !== signInOf(this.saved, app)) this.halt(app);
    this.refresh();
  }

  /** What a factory read and answered with these connections: this computer goes on from there. */
  readThere(seen: ReadThere): void {
    const s = this.saved;
    const upTo = this.now() + SKEW_MS;
    const time = (mine: number | undefined, its: number | undefined): number | undefined => (its === undefined || its > upTo ? mine : Math.max(mine ?? 0, its));
    const placed = (bot: SavedBot, places: readonly string[] = []): SavedBot => ({ ...bot, places: [...new Set([...bot.places, ...places])].slice(-PLACES_KEPT) });
    const known = new Set(s.taken);
    const repos = new Map((seen.repos ?? []).map((r) => [r.key, r]));
    const on = s.telegram;
    this.save({
      ...(s.github ? { github: { ...s.github, repos: s.github.repos.map((r) => { const its = repos.get(repoKey(r)); const [issues, pulls] = [time(r.issues, its?.issues), time(r.pulls, its?.pulls)]; return { ...r, ...(issues === undefined ? {} : { issues }), ...(pulls === undefined ? {} : { pulls }) }; }) } } : {}),
      ...(s.linear ? { linear: { ...s.linear, ...((since) => (since === undefined ? {} : { since }))(time(s.linear.since, seen.linear)) } } : {}),
      ...(s.discord ? { discord: placed(s.discord, seen.discord) } : {}),
      ...(on ? { telegram: { ...placed(on, seen.telegram?.places), ...((offset) => (offset === undefined ? {} : { offset }))(seen.telegram?.offset === undefined ? on.offset : Math.max(on.offset ?? 0, seen.telegram.offset)) } } : {}),
      last: Object.fromEntries(Object.entries({ ...s.last, ...seen.last }).slice(-LAST_KEPT)),
    });
    const fresh = seen.taken.filter((k) => !known.has(k));
    // The newest few go to your other computers with each save.
    for (let i = 0; i < fresh.length; i += TAKEN_TOLD) this.save({ taken: [...this.saved.taken, ...fresh.slice(i, i + TAKEN_TOLD)].slice(-TAKEN_KEPT) });
  }

  /** Whether a factory may talk for your whales while your computers are off ('' none), on all your computers. */
  setTalk(factory: string): void {
    this.save({ talk: { factory, at: Math.max(this.now(), (this.saved.talk?.at ?? 0) + 1) } });
  }

  sibling(address: string, up: boolean): void {
    if (up) {
      this.deps.own?.()?.send(KEYS, sharedOutside(this.saved), address);
      return void this.deps.own?.()?.send(HERE, { listens: this.wants() }, address);
    }
    if (this.theirs.delete(address)) this.refresh();
  }

  /** The accounts this computer would listen with. */
  private wants(): string[] {
    return CONNECTED_APPS.filter((app) => this.wanted(app)).flatMap((app) => this.accounts(app));
  }

  /** What it listens to, by a name every computer of yours gives it: the bot, you in Linear, each repository. */
  private accounts(app: ConnectedApp): string[] {
    const s = this.saved;
    if (app === 'github') return (s.github?.repos ?? []).map(repoAccount);
    return [`${app}:${(isBot(app) ? s[app]?.bot.id : s[app]?.me.id) ?? ''}`];
  }

  /** Another computer of yours listens to this too: the first by address goes on. */
  private isElsewhere(account: string): boolean {
    const me = this.deps.own?.()?.address;
    return me !== undefined && [...this.theirs].some(([address, listens]) => listens.includes(account) && address < me);
  }

  // ---- which run

  private whalesOn(app: ConnectedApp): Sentinel[] {
    return this.deps.whales().filter((w) => canGoOutside(w) && w.outside?.apps.includes(app));
  }

  private wanted(app: ConnectedApp): boolean {
    if (!this.saved[app]) return false;
    if (isBot(app) && this.codes.waits(app)) return true;
    if (app === 'github' && !this.isMyGh()) return false;
    return this.whalesOn(app).length > 0 && (app !== 'github' || Boolean(this.saved.github?.repos.length));
  }

  /** gh here is signed in as you, by its user id. Not known yet: it is asked, and this looks again. */
  private isMyGh(): boolean {
    const me = this.saved.github?.me.id;
    if (this.deps.pretend) return true;
    if (!this.ghAsking && this.now() - (this.ghAs?.at ?? Number.NEGATIVE_INFINITY) > GH_AGAIN_MS) {
      this.ghAsking = true;
      void whoOnGitHub(this.deps.gh)
        .then(
          ({ id }) => ({ id, at: this.now() }),
          // GitHub not answering says nothing about who gh is: asked again soon.
          (err: unknown) => ({ id: /sign|auth|install/i.test(said(err)) ? '' : (this.ghAs?.id ?? ''), at: this.now() - GH_AGAIN_MS + GH_SOON_MS }),
        )
        .then((as) => {
          this.ghAsking = false;
          this.ghAs = as;
          clearTimeout(this.ghTimer);
          if (!this.started) return;
          if (as.id !== this.saved.github?.me.id) {
            this.ghTimer = setTimeout(() => this.refresh(), GH_AGAIN_MS);
            this.ghTimer.unref?.();
          }
          this.refresh();
        });
    }
    return me !== undefined && this.ghAs?.id === me;
  }

  /** Connected, with whales there, and gh here is somebody else's: another computer of yours does it. */
  private wrongGh = (): boolean => this.ghAs !== undefined && this.saved.github !== undefined && this.saved.github.repos.length > 0 && this.whalesOn('github').length > 0 && !this.isMyGh();

  /** Start and stop what should run now, and show it. */
  refresh(): void {
    if (!this.started) return;
    if (this.deps.holds?.()) {
      for (const app of CONNECTED_APPS) this.halt(app);
      clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(() => this.refresh(), HOLD_LOOK_MS);
      this.holdTimer.unref?.();
      this.tellOwn();
      return this.show();
    }
    this.sendLate();
    const waited = this.waiting;
    this.waiting = [];
    for (const app of CONNECTED_APPS) {
      const now = this.running.get(app);
      const want: OutsideLink = !this.saved[app] ? 'off' : !this.wanted(app) ? 'idle' : this.accounts(app).every((a) => this.isElsewhere(a)) ? 'standby' : 'connecting';
      if (want === 'connecting') {
        if (now?.connector) now.connector.update?.();
        else if (now?.link !== 'listening' || !this.deps.pretend) this.run(app);
      } else if (now?.connector || now?.link !== want) {
        this.halt(app);
        this.running.set(app, { link: want });
      }
      if (app === 'github' && want === 'idle' && this.wrongGh()) {
        const elsewhere = this.accounts(app).some((a) => [...this.theirs.values()].some((l) => l.includes(a)));
        this.running.set(app, elsewhere ? { link: 'standby' } : { link: 'error', error: `gh isn’t signed in as ${this.saved.github!.me.name} here, so whales can’t answer there from this computer` });
      }
    }
    // Their connector stopped meanwhile: the answer goes by its address.
    for (const { app, heard } of waited) void this.hear(app, { ...heard, post: (text, whale) => this.answerThere(app, heard.to, text, whale) });
    this.tellOwn();
    this.show();
  }

  private tellOwn(): void {
    const listens = this.wants();
    const words = JSON.stringify(listens);
    if (words === this.told) return;
    this.told = words;
    this.deps.own?.()?.send(HERE, { listens });
  }

  /** The network came up: whoever is there hears it. */
  networkUp(): void {
    this.told = '';
    this.theirs.clear();
    this.refresh();
  }

  private run(app: ConnectedApp): void {
    this.running.set(app, { link: this.deps.pretend ? 'listening' : 'connecting' });
    if (this.deps.pretend) return;
    const base: ConnectorDeps = {
      now: this.now,
      heard: (h) => void this.hear(app, h, connector),
      state: (link, error) => {
        if (this.running.get(app)?.connector !== connector) return;
        this.running.set(app, { connector, link, ...(error ? { error } : {}) });
        this.show();
      },
      log: this.deps.log ?? (() => undefined),
    };
    const connector = this.make(app, base);
    this.running.set(app, { connector, link: 'connecting' });
    connector.start();
  }

  private make(app: ConnectedApp, base: ConnectorDeps): Connector {
    const { gh, fetch, linearBase, connect } = this.deps;
    const s = this.saved;
    switch (app) {
      case 'github':
        return new GitHubConnector({
          ...base,
          gh,
          me: s.github!.me,
          repos: () => (this.saved.github?.repos ?? []).filter((r) => !this.isElsewhere(repoAccount(r))),
          saw: (key, where, at) => this.changeRepo(key, { [where]: at }),
          trouble: (key, words) => {
            if (words) this.troubles.set(key, words);
            else this.troubles.delete(key);
            this.show();
          },
        });
      case 'linear':
        return new LinearConnector({ ...base, fetch, key: s.linear!.key, me: s.linear!.me, since: () => this.saved.linear?.since, saw: (since) => this.saved.linear && this.saved.linear.since !== since && this.save({ linear: { ...this.saved.linear, since } }), ...(linearBase ? { base: linearBase } : {}) });
      case 'discord':
        return new DiscordConnector({ ...base, ...this.botDeps('discord'), fetch, token: s.discord!.token, ...(connect ? { connect } : {}) });
      case 'telegram':
        return new TelegramConnector({ ...base, ...this.botDeps('telegram'), fetch, token: s.telegram!.token, offset: () => this.saved.telegram?.offset, sawTo: (offset) => this.changeBot('telegram', { offset }) });
    }
  }

  private botDeps(app: BotApp): Omit<BotDeps, keyof ConnectorDeps> {
    return {
      bot: this.saved[app]!.bot,
      owner: () => this.saved[app]?.me,
      known: (place) => this.saved[app]?.places.includes(place) ?? false,
      ownerIn: (place) => {
        const places = this.saved[app]?.places ?? [];
        if (!places.includes(place)) this.changeBot(app, { places: [...places, place].slice(-PLACES_KEPT) });
      },
      code: (from, text) => {
        const r = this.codes.take(app, text);
        if (r === 'no-code') return undefined;
        if (r === 'wrong') return 'That code isn’t right. Make a new one in Beluga: Settings › Connections › Whales.';
        this.changeBot(app, { me: from }, true);
        // Told before a connector with nothing else to hear stops.
        setTimeout(() => this.refresh(), 5_000).unref?.();
        this.show();
        return `Hello ${from.name}. From now on I know this account is you.`;
      },
    };
  }

  private halt(app: ConnectedApp): void {
    const r = this.running.get(app);
    this.running.delete(app);
    r?.connector?.stop();
  }

  // ---- a message

  /** Post an answer to a message that came while another place talked for this computer. */
  async answerThere(app: ConnectedApp, to: unknown, text: string, whale?: string): Promise<void> {
    if (!this.saved[app]) throw new OutsideError('It is not connected any more');
    const nothing = (): void => undefined;
    const connector = this.running.get(app)?.connector ?? this.make(app, { now: this.now, heard: nothing, state: nothing, log: this.deps.log ?? nothing });
    await connector.postTo(to, text, whale);
  }

  private async hear(app: ConnectedApp, h: Heard, from?: Connector): Promise<void> {
    const key = `${app}:${h.key}`;
    if (this.saved.taken.includes(key)) return;
    if (this.deps.holds?.()) {
      if (!this.waiting.some((w) => w.app === app && w.heard.key === h.key)) this.waiting = [...this.waiting, { app, heard: h }].slice(-WAITING_MAX);
      return;
    }
    // Kept before anything starts: a crash loses an answer, it never gives two.
    this.save({ taken: [...this.saved.taken, key].slice(-TAKEN_KEPT) });
    const post = async (text: string, whale?: string): Promise<void> => {
      const stopped = (): boolean => !this.started || (from !== undefined && this.running.get(app)?.connector !== from);
      // On the factory it is the computer's now. Here only its connector went (a sleep, another sign-in): it goes by its address.
      if (stopped()) return this.deps.posting || !this.started ? undefined : this.sendLater({ app, to: h.to, text, whale });
      if (!h.owner && !this.mayPost(`${app}:${h.place}`)) return;
      if (this.deps.twice?.() && (await h.answered?.().catch(() => false))) return;
      // Looked again: that took a moment.
      if (stopped() && !this.deps.posting && this.started) return this.sendLater({ app, to: h.to, text, whale });
      if (stopped() || this.deps.posting?.({ app, key: h.key }, text) === false) return;
      await h.post(text, whale).catch((err: unknown) => this.deps.log?.(`an answer didn’t reach ${app}: ${said(err)}`));
    };
    const here = this.whalesOn(app);
    // Someone else hears only of the ones that may answer them.
    const theirs = h.owner ? here : here.filter((w) => w.outside?.others);
    if (!here.length) return;
    const placeKey = `${app}:${h.place}`;
    const meant = whaleMeant(h.said, here, this.saved.last[placeKey]);
    if ('among' in meant) {
      const among = meant.among.filter((w) => theirs.includes(w));
      if (among.length) await post(whoIsHere(among, h.how));
      return;
    }
    const { whale } = meant;
    const name = botOf(whale).name;
    if (h.owner || theirs.includes(whale)) this.talkedTo(placeKey, whale.id);
    if (!meant.text) return post('I’m here. Write what you want to know after my name.', name);
    const done = h.working && (h.owner || theirs.includes(whale)) ? h.working() : undefined;
    try {
      const thread = h.owner ? await h.thread?.().catch(() => undefined) : undefined;
      const answer = await this.deps.hear({ app, key: h.key, whale: whale.id, text: meant.text, who: h.who, owner: h.owner, to: h.to, ...(thread ? { thread } : {}), ...(h.where ? { where: h.where } : {}), ...(h.url ? { url: h.url } : {}) });
      done?.();
      if (answer) await post(answer, name);
    } catch (err) {
      done?.();
      if (!(err instanceof OutsideRefusal)) this.deps.log?.(`a whale had no answer for ${app}`);
      await post(err instanceof OutsideRefusal ? err.message : 'I couldn’t answer that. Try again later.', name);
    }
  }

  /** An answer that was ready while nothing may go out here: once it may. */
  private sendLater(a: LateAnswer): void {
    this.late = [...this.late, a].slice(-WAITING_MAX);
    if (!this.deps.holds?.()) this.sendLate();
  }

  private sendLate(): void {
    const late = this.late;
    this.late = [];
    for (const a of late) void this.answerThere(a.app, a.to, a.text, a.whale).catch((err: unknown) => this.deps.log?.(`an answer didn’t reach ${a.app}: ${said(err)}`));
  }

  private mayPost(place: string): boolean {
    const now = this.now();
    const recent = (this.posted.get(place) ?? []).filter((at) => now - at < HOUR);
    if (recent.length >= OTHERS_POSTS) return false;
    this.posted.set(place, [...recent, now]);
    return true;
  }

  private talkedTo(place: string, whale: string): void {
    if (this.saved.last[place] === whale) return;
    const { [place]: _was, ...others } = this.saved.last;
    this.save({ last: Object.fromEntries([...Object.entries(others), [place, whale] as const].slice(-LAST_KEPT)) });
  }

  // ---- kept, and shown

  private changeRepo(key: string, change: Partial<SavedRepo>): void {
    const { github } = this.saved;
    const was = github?.repos.find((r) => repoKey(r) === key);
    if (github && was && Object.entries(change).some(([k, v]) => was[k as keyof SavedRepo] !== v)) this.save({ github: { ...github, repos: github.repos.map((r) => (repoKey(r) === key ? { ...r, ...change } : r)) } });
  }

  private changeBot(app: BotApp, change: Partial<SavedBot>, yours = false): void {
    const was = this.saved[app];
    if (was) this.save({ [app]: { ...was, ...change } }, yours ? app : undefined);
  }

  /** `app`: you connected, changed or disconnected it, so this one counts from now on all your computers. */
  private save(change: Partial<OutsideSaved>, app?: ConnectedApp): void {
    const at = app ? { at: { ...this.saved.at, [app]: Math.max(this.now(), (this.saved.at[app] ?? 0) + 1) } } : {};
    this.saved = { ...this.saved, ...change, ...at };
    saveOutside(this.deps.file, this.saved);
    this.tellKeys(change);
  }

  /** What changed, for your other computers: one of them may listen next. */
  private tellKeys(change: Partial<OutsideSaved>): void {
    const own = this.deps.own?.();
    if (!own) return;
    const apps = CONNECTED_APPS.filter((app) => app in change);
    const told: SharedOutside = {
      ...(apps.length ? { at: Object.fromEntries(apps.map((app) => [app, atOf(this.saved, app)])), ...Object.fromEntries(apps.map((app) => [app, this.saved[app] ?? null])) } : {}),
      ...(change.taken ? { taken: change.taken.slice(-TAKEN_TOLD) } : {}),
      ...(change.last ? { last: Object.fromEntries(Object.entries(change.last).slice(-1)) } : {}),
      ...(change.talk ? { talk: change.talk } : {}),
    };
    own.send(KEYS, told);
  }

  private viewOf(app: ConnectedApp): OutsideAppView {
    const s = this.saved;
    const r = this.running.get(app);
    const state = { link: r?.link ?? (s[app] ? ('idle' as const) : ('off' as const)), ...(r?.error ? { error: r.error } : {}) };
    if (app === 'github') {
      if (!s.github) return state;
      const repos = s.github.repos.map((x) => ({ name: `${x.owner}/${x.repo}`, ...(x.public ? { public: true as const } : {}), ...(this.troubles.has(repoKey(x)) ? { trouble: this.troubles.get(repoKey(x))! } : {}) }));
      return { ...state, as: s.github.me.name, me: s.github.me.name, repos };
    }
    if (app === 'linear') return s.linear ? { ...state, as: s.linear.workspace ?? s.linear.me.name, me: s.linear.me.name } : state;
    const bot = s[app];
    if (!bot) return state;
    return { ...state, as: bot.bot.name, ...(bot.me ? { me: bot.me.name } : {}), ...(app === 'discord' ? { invite: discordInvite(bot.bot.id) } : {}) };
  }

  private show(): void {
    if (!this.started) return;
    const view: OutsideView = { github: this.viewOf('github'), linear: this.viewOf('linear'), discord: this.viewOf('discord'), telegram: this.viewOf('telegram') };
    const words = JSON.stringify(view);
    if (words === this.shown) return;
    this.shown = words;
    this.deps.dispatch(view);
  }

  /** The demo: some of it connected already, with nobody on the other side. */
  seed(saved: Partial<OutsideSaved>): void {
    this.save(saved);
    this.refresh();
  }
}
