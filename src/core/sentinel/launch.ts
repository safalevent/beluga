import { GH_SETUP } from '../../shared/agent-installs.js';
import { familyIds } from '../threads/family.js';
import { belugaHome } from '../home.js';
import type { Session } from '../session.js';
import type { Store } from '../store.js';
import { assistantOf } from '../assistant/registry.js';
import { busyChannels } from '../board/work.js';
import { assistantChannel, assistantChatOf } from '../../shared/assistant.js';
import { commandEnv, fetchSource } from '../views/sources.js';
import { ghRepoEnv } from '../../workspaces/github.js';
import type { Source } from '../../shared/view-spec.js';
import { gatewayOf } from '../gateway/registry.js';
import { isFinal } from '../gateway/model.js';
import { agentLabel } from '../../shared/agent-label.js';
import { defaultAgentOf } from '../../protocol.js';
import { networkOf, watchNetwork } from '../network.js';
import { SentinelSync } from './account-sync.js';
import { podSources } from './pod-sources.js';
import { LacksHere } from './can-run-here.js';
import { FileMirror, NumberMirror, RunMirror } from './mirror.js';
import { computerName } from '../computer-name.js';
import { git, status } from '../../workspaces/git.js';
import { findPr, mergePr } from '../../workspaces/pr.js';
import type { PullRequest } from '../work-store.js';
import { runGhCli } from '../issues/gh.js';
import { runCm } from '../../workspaces/plastic.js';
import { loadStripeFile } from '../stripe-earnings.js';
import { openNgrokAt, openTunnel } from '../../net/tunnel.js';
import { postFromOutside } from '../../net/public-post.js';
import { demoGitHub, demoServices, demoTriggers, seedDemoSentinel } from './demo.js';
import type { FetchLike, TriggerDeps, WebhookTunnel } from './triggers/types.js';
import { LINEAR_VARIABLE } from './triggers/kinds.js';
import { belugaEnv } from '../beluga-env.js';
import { linearCall } from '../board/sync/linear.js';
import { syncOf } from '../board/sync/sync.js';
import { attachSentinel, detachSentinel } from './registry.js';
import type { PrLook, PrPlace, SentinelChat, SentinelClaude, SentinelFriends, SentinelGitHub, SentinelPlaces, SentinelWake } from './runner.js';
import { wakeRefusal } from './wake.js';
import { plasticDeps, plasticPort } from './plastic-port.js';
import { Sentinels, type SentinelsDeps } from './sentinels.js';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { runAsAsker } from '../client-context.js';
import { careOf } from '../../factory/chrome/registry.js';
import { factoriesOf, factoryExtensionOf, memberPolicyOf } from '../../factory/host.js';
import { accountOf, askerFor, memberOf, teamBehind } from '../../factory/sentinel-rule.js';
import { coverFile, launchCoverHere } from '../../factory/cover-launch.js';
import { readKept, stillThere } from '../../factory/cover-kept.js';
import { coverHomeOf } from '../../factory/cover-home.js';
import { COVER_HOLD_MS } from './cover.js';
import { placesOf } from '../../factory/places-here.js';
import { isFactoryPlace } from '../../shared/whale-places.js';
import { CHATS_PROJECT } from '../../workspaces/manager.js';
import { type Sentinel, stepAgent } from './model.js';
import { launchWhales, sharedWhaleDeps } from '../friend-share/whale-launch.js';
import { ownWorkOf } from '../../machines/own-work.js';
import { keepWidgetSnapshot } from './widgets.js';
import path from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { isSecretHere } from '../shares.js';
import { computerProbe } from './triggers/computer-probe.js';
import { ComputerAddresses, waitForReach } from './triggers/webhook-address.js';
import { folderPath } from './triggers/computer.js';

/** Somebody sits at this computer: Linux without a screen is a server. */
const hasDesktop = process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);

/**
 * Start Sentinel for the daemon (the Mac app's Beluga): sentinels in ~/.beluga/sentinel.json,
 * their runs' folders in ~/.beluga/sentinel/runs. The demo's live in memory and start with four
 * sentinels and their history. → stop.
 */

export interface SentinelHost {
  readonly session: Session;
  readonly store: Store;
  readonly demo: boolean;
}

export function launchSentinel(host: SentinelHost): () => void {
  const { session, store } = host;
  // The demo's history is made "in the past".
  let back = 0;
  const claude = ownClaude(session, store);
  const services = host.demo ? demoServices() : undefined;
  const demoFiles = host.demo ? mkdtempSync(path.join(tmpdir(), 'beluga-demo-whales-')) : undefined;
  const onAFactory = !host.demo && existsSync(path.join(belugaHome(), 'factory', 'factory.json'));
  const parts: SentinelsDeps = {
    store,
    dir: host.demo ? null : belugaHome(),
    ...(demoFiles ? { filesHome: demoFiles } : {}),
    now: () => Date.now() - back,
    selfId: () => session.selfId,
    // Kept on more than one computer of yours: one of them runs each slot (BLG-1486).
    scheduledHere: (id) => ownWorkOf(session)?.scheduledHere(id) ?? true,
    // The five-hour window of your Claude: thinking gives way to your own work when it runs out.
    ...(host.demo ? {} : { planUsed: () => store.getState().self?.usage?.fiveHour?.pct }),
    claude,
    places: sentinelPlaces(session),
    // A script step's gh works on origin's repository (a fork's own, not the original), as Beluga does.
    envFor: (cwd) => ({ ...ghRepoEnv(cwd), ...commandEnv(cwd) }),
    ready: modelHere(store),
    ...(host.demo || onAFactory ? {} : { podSources: podSources(session) }),
    ...(onAFactory ? onFactory(session, store) : {}),
    notify: (e) => session.notifier.notify(e),
    // The demo's pull requests open, pass and merge without GitHub.
    github: host.demo ? demoGitHub() : github(session, store),
    chat: chat(session, store),
    answer: async (system, prompt, signal) => (await session.answerChat({ system, prompt, images: [], signal })).text,
    folderRefusal,
    desktop: hasDesktop,
    stopChat: (channel) => {
      if (busyChannels(store.getState().log).has(channel)) session.host.stopRun(channel);
      session.host.forgetContext(channel);
    },
    wake: wake(session, store),
    friends: friends(session),
    // The demo's GitHub, Stripe, Sentry, sites and tunnel answer without the network.
    triggers: host.demo ? demoTriggers(store) : triggers(session, store),
    fetchSource: sourceRows,
    // Its own variables, kept beside your others in env.json: never in the state, nor on another computer.
    vars: {
      of: (id) => session.env.sentinelVars(id),
      names: (id, projectId, opts) => session.env.sentinelNames(id, projectId, opts),
      set: (id, key, value) => session.env.setSentinelVar(id, key, value),
      forget: (id) => session.env.forgetSentinel(id),
      pod: () => session.env.podVars(),
      setPod: (key, value) => session.env.setPodVar(key, value),
    },
    ...(services ? { fetch: services.fetch } : {}),
    // The Stripe revenue recipe calls Stripe with the key Earnings keeps for the project.
    serviceEnv: (projectId) => {
      if (services) return services.env;
      const root = projectId ? store.getState().projects.find((p) => p.id === projectId)?.root : undefined;
      const key = root && !host.demo ? loadStripeFile().projects[root]?.key : undefined;
      return key ? { STRIPE_EARNINGS_KEY: key } : {};
    },
  };
  const shared = sharedWhaleDeps(session);
  const factoryHas = host.demo || onAFactory ? undefined : heldAtFirst(session, belugaHome());
  let lacksHere: LacksHere | undefined;
  const sentinels = new Sentinels({
    ...parts,
    // A factory that covers for this computer may have run what is due (BLG-1810): asked first. Until its part here is up, for a moment, all wait.
    // And one that came from another computer of yours waits for it while something it needs isn't here (can-run-here.ts).
    ...(onAFactory ? {} : { held: (s: Sentinel) => (s.places?.only === true && notHere(session, s)) || (factoryHas?.(s) ?? false) || shared.held(s) || lacksHere?.of(s) !== undefined, sharedIn: shared.sharedIn }),
  });
  attachSentinel(session, sentinels);
  const port = sentinels.whalePort();
  const settings = host.demo ? undefined : new SentinelSync(sentinels.syncPort(), belugaHome());
  const ranHere = (id: string): boolean => port.runsOf(id).some((r) => r.state === 'done' && !r.on && !r.ranBy);
  settings?.noteBefore(ranHere);
  if (settings && !onAFactory) lacksHere = new LacksHere({ env: (s) => foundHere(session, port.env(s.projectId, s.id), s.projectId), came: (s) => settings.cameHere(s.id) && !ranHere(s.id) });
  const stopLacks = lacksHere ? showLacks(store, sentinels, lacksHere) : () => undefined;
  // Whales shared with friends: yours that a friend has too, and theirs you accepted. A factory's are its members', never a friend's.
  const stopWhales = onAFactory ? () => undefined : launchWhales({ session, store, sentinels, demo: host.demo });
  // On a factory: standby copies of its members' own sentinels, for while their computers are off.
  const stopCover = onAFactory ? launchCoverHere(session, parts, belugaHome()) : () => undefined;
  // The same sentinels on every computer of yours (BLG-1499): never the demo's.
  const stopSync = settings ? keepInStep(session, sentinels, settings) : () => undefined;
  const stopSeed = host.demo && !sentinels.list().length ? seedDemoSentinel(store, sentinels, (ms) => (back = ms)) : () => undefined;
  // The boards' tiles for the desktop: macOS's widgets (BLG-309) and the tiles that lie there. Never the demo's.
  const stopWidgets = !host.demo && hasDesktop ? keepWidgetSnapshot(store, path.join(belugaHome(), 'widgets'), (id) => store.getState().projects.find((p) => p.id === id)?.root) : () => undefined;
  return () => {
    stopLacks();
    stopWhales();
    stopCover();
    stopSync();
    stopWidgets();
    stopSeed();
    claude.close();
    detachSentinel(session);
    sentinels.stopAll();
    if (demoFiles) rmSync(demoFiles, { recursive: true, force: true });
    store.dispatch({ type: 'sentinel_off' });
  };
}

/** It runs on another place alone. Until this computer knows which it is, only what is a factory's waits. */
const notHere = (session: Session, s: Sentinel): boolean => placesOf(session)?.notHere(s) ?? isFactoryPlace(s.places?.ids[0] ?? '');

/**
 * Whether a sentinel waits because a factory may have it (factory/cover-home.ts). Until that part is up
 * here (never, while you are signed out) by what was written down: all for a moment, and what may
 * change something for as long as the factory may still run it.
 */
function heldAtFirst(session: Session, home: string): NonNullable<SentinelsDeps['held']> {
  const startedAt = Date.now();
  const { kept, lost } = readKept(coverFile(home));
  const covered = lost || kept.factory !== '' || kept.before.length > 0;
  return (s) => coverHomeOf(session)?.held(s) ?? (covered && (Date.now() - startedAt < COVER_HOLD_MS || (s.access !== 'look' && stillThere(kept, Date.now()).has(s.id))));
}

/** A step's model on this computer: an agent that isn't here or isn't signed in gives way at once; the rest is tried. */
function modelHere(store: Store): NonNullable<SentinelsDeps['ready']> {
  return async (_s, choice) => {
    const agent = stepAgent(choice);
    if (!agent) return { label: 'Your agent' };
    const rt = store.getState().runtimes.find((r) => r.id === agent.runtime);
    const why = !rt ? undefined : !rt.available ? (rt.why ?? `${agent.label} isn’t set up here`) : rt.state === 'signed_out' ? `${agent.label} is not signed in` : undefined;
    return { label: [agent.label, agent.model].filter(Boolean).join(' · '), agent, ...(why ? { why } : {}) };
  };
}

/**
 * On a factory (docs/factory.md, Sentinels): a sentinel is the member's who made it. Its chats and
 * worktrees are theirs and Private, its steps run on what they picked with their sign-in, git name
 * and token there, and an agent working for one member never reaches another's.
 */
function onFactory(session: Session, store: Store): Pick<SentinelsDeps, 'care' | 'planUsed' | 'as' | 'ready' | 'scope' | 'unlocked' | 'maySee' | 'mayWake' | 'notify' | 'envFor' | 'places'> {
  const ctl = session.workspaces;
  const places = sentinelPlaces(session);
  const ext = () => factoryExtensionOf(session);
  return {
    as: (s, make) => runAsAsker(askerFor(s), make),
    // Up a moment after the pod: until then nothing is held up by it.
    care: {
      before: async (s, runs) => careOf(session)?.before(s, runs),
      failed: async (s, run, runs) => careOf(session)?.failed(s, run, runs),
      check: async (s) => (await careOf(session)?.check(s)) ?? 'Beluga is still starting there: look again in a minute.',
      fix: async (s) => (await careOf(session)?.fix(s)) ?? 'Beluga is still starting there: try again in a minute.',
      limits: () => careOf(session)?.limits() ?? [],
    },
    planUsed: (s) => ext()?.memberPlan?.(accountOf(s), 'claude'),
    unlocked: (id) => memberPolicyOf(session)?.unlocked?.(id) ?? false,
    ready: async (s, choice) => {
      const look = ext()?.sentinelModel;
      if (!look) throw new Error('This factory is still starting');
      return look(accountOf(s), s.id, choice, memberOf(s));
    },
    scope: (member, channel) => {
      const made = teamBehind(store.getState().projects, channel);
      if (made) return made;
      return member ? { kind: 'member', id: member, name: factoriesOf(session)[0]?.members.find((m) => m.peerId === member)?.name ?? member } : 'nobody';
    },
    // Only its owner's own work, or work they were let in to: every chat here looks like this Beluga's own.
    mayWake: (member, to) => {
      const id = /ws:([\w-]+)$/.exec(to)?.[1];
      return !member || (id && memberPolicyOf(session)?.worksIn?.(member, id)) ? undefined : 'a whale wakes only its owner’s own chats';
    },
    // Whose it is hears of it on their own computer (factory/sentinel-mirror.ts): never on whichever app is linked here.
    notify: (e, s) => {
      if (!memberOf(s)) session.notifier.notify(e);
    },
    maySee: (member, workspaceId) => !memberPolicyOf(session)?.hidden(member).has(workspaceId),
    envFor: (cwd, s) => ({ ...ghRepoEnv(cwd), ...commandEnv(cwd), ...(s ? ext()?.gitEnvOf?.(accountOf(s)) : {}) }),
    ...(places && ctl
      ? {
          places: {
            ...places,
            homeChat: async (title) => {
              const ws = await ctl.newChat(CHATS_PROJECT, title, undefined, { quiet: true });
              return ws ? { channel: `ws:${ws.id}`, workspaceId: ws.id } : undefined;
            },
          },
        }
      : {}),
  };
}

/** What this computer lacks for whales that came from your others, kept for the screens. → stop. */
function showLacks(store: Store, sentinels: Sentinels, lacksHere: LacksHere): () => void {
  let said = '{}';
  const look = (): void => {
    const lacks = Object.fromEntries(sentinels.list().flatMap((s) => ((why) => (why ? [[s.id, why]] : []))(lacksHere.of(s))));
    const text = JSON.stringify(lacks);
    if (text === said) return;
    said = text;
    store.dispatch({ type: 'sentinel_lacks', lacks });
  };
  const timer = setInterval(look, LOOK_MS);
  timer.unref();
  queueMicrotask(look);
  return () => clearInterval(timer);
}

/** How often the whales' folders are looked at for a change no run made. */
const FILES_MS = 5 * 60_000;
const LOOK_MS = 30_000;
/** A run writes its report, its numbers and its files as it ends: the others hear of all of it together. */
const SETTLED_MS = 1_500;

/** Your sentinels kept in step with your other computers while the network runs: their settings (account-sync.ts), and what they do and make (mirror.ts). → stop. */
function keepInStep(session: Session, sentinels: Sentinels, store: SentinelSync): () => void {
  let account: { changed(name: string, keys?: readonly string[]): void } | undefined;
  let offStore: (() => void) | undefined;
  let soon: NodeJS.Timeout | undefined;
  const later = (): void => {
    clearTimeout(soon);
    soon = setTimeout(() => tell([runs, ...made]), SETTLED_MS);
    soon.unref();
  };
  // Took some: the two compare again, as one answer holds only so much.
  const mirror = { port: sentinels.whalePort(), files: sentinels.whaleFiles, dir: belugaHome(), computer: computerName, took: later };
  const runs = new RunMirror(mirror);
  const made = [new NumberMirror(mirror), new FileMirror(mirror)];
  // Never with keys: a run and its files are too much for the sealed updates friends keep for a computer that is off. The two compare when they meet.
  const tell = (of: ReadonlyArray<{ readonly name: string }>): void => {
    for (const x of of) account?.changed(x.name);
  };
  const offRuns = sentinels.onRunEnd(later);
  // What a factory did while this computer was off is news for the others too.
  const offAdopted = sentinels.onAdopted(later);
  const offGone = session.store.onAction((a) => {
    if (a.type === 'sentinel_runs_gone' && runs.removed(a.ids).length) later();
  });
  const files = setInterval(() => tell(made), FILES_MS);
  files.unref();
  const offChange = sentinels.onChange((c) => {
    if (c.removed && !c.remote) for (const id of c.ids) store.removed(id);
    // Ours go to your other computers at once; one taken from them is compared again with the rest.
    account?.changed(store.name, c.remote ? undefined : c.ids);
  });
  const pod = sentinels.pod.ledger;
  const offPod = sentinels.onPod((keys) => account?.changed(pod.name, keys));
  const offWatch = watchNetwork(session, (service) => {
    offStore?.();
    offStore = undefined;
    account = service?.mesh.account;
    if (service) {
      const offs = [store, runs, ...made, pod].map((x) => service.mesh.account.add(x));
      offStore = () => offs.forEach((off) => off());
    }
  });
  return () => {
    clearTimeout(soon);
    clearInterval(files);
    offRuns();
    offAdopted();
    offGone();
    offPod();
    offWatch();
    offStore?.();
    offChange();
  };
}

/**
 * A Keep the numbers step's source, run as views run theirs (your environment, the source's own
 * checks: never a credential file), fresh each run. It's your own sentinel's, so it doesn't wait for a
 * yes the way a command in a chat does; a change by your Claude to it pauses the sentinel instead.
 * Your Claude checking or testing one alone (`byClaude`: before saving, sentinel_test) runs what's
 * read-only by itself (a database, a file, an address without your variables); a command, or an
 * address that would carry one of your variables, waits for your yes (Run Now, or a view's Run).
 */
async function sourceRows(source: Source, cwd: string, _signal: AbortSignal, opts?: { readonly byClaude?: boolean; readonly vars?: Readonly<Record<string, string>>; readonly bare?: boolean }): Promise<{ readonly rows: readonly import('../../shared/view-spec.js').Row[]; readonly columns: readonly string[] } | { readonly needsYes: string } | string> {
  // Its own variables, and its project's that an address names: only then is what comes back its alone.
  if (opts?.bare && 'cwd' in source && source.cwd) return 'a friend’s whale reads nothing from a folder it names here';
  const vars = { ...(opts?.bare ? {} : namedVars(source, cwd)), ...opts?.vars };
  const got = await fetchSource(source, { offset: 0, limit: 5000 }, { cwd, confirm: !opts?.byClaude, fresh: true, ...(Object.keys(vars).length ? { vars } : {}), ...(opts?.bare ? { bare: true } : {}) });
  if ('needsApproval' in got) return opts?.byClaude ? { needsYes: got.what } : `it needs your yes first: ${got.what}`;
  if ('notKept' in got) return 'nothing came back';
  return { rows: got.rows, columns: got.columns };
}

/** Your project's variables that an address's headers name ($API_TOKEN), where they differ from yours: a view knows only yours. */
function namedVars(source: Source, cwd: string): Record<string, string> {
  if (source.kind !== 'http') return {};
  const here = commandEnv(cwd);
  const yours = commandEnv();
  const names = Object.values(source.headers ?? {}).flatMap((v) => [...v.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g)].map((m) => m[1]!));
  return Object.fromEntries(names.flatMap((n) => (here[n] !== undefined && here[n] !== yours[n] ? [[n, here[n]]] : [])));
}

/** Where the event triggers look: gh, the web, Earnings' Stripe keys, your variables, a Cloudflare quick tunnel. */
function triggers(session: Session, store: Store): Omit<TriggerDeps, 'store' | 'selfId'> {
  const rootOf = (id: string | undefined): string | undefined => (id ? store.getState().projects.find((p) => p.id === id)?.root : undefined);
  return {
    gh: runGhCli,
    repoOf: async (id) => session.workspaces?.mainSync.githubRepo(id),
    cm: runCm,
    plasticOf: (id) => {
      const p = store.getState().projects.find((x) => x.id === id);
      // Not loaded yet (Beluga just started, cm slow): looked at again in minutes, not taken for "not on Plastic".
      if (!p) throw new Error('Its project is still loading');
      return p.root && p.plastic ? { root: p.root, ...(p.plastic.branch ? { branch: p.plastic.branch } : {}) } : undefined;
    },
    fetch: globalThis.fetch as unknown as FetchLike,
    stripeKey: (id) => {
      const root = rootOf(id);
      return root ? loadStripeFile().projects[root]?.key : undefined;
    },
    linearKey: (id) => boardLinearKey(session, id),
    linear: (key, name, query, variables) => linearCall(key, name, query, variables, { ...(belugaEnv('LINEAR_API') ? { base: belugaEnv('LINEAR_API')! } : {}), maxRetries: 1 }),
    // Loaded when a whale first reads mail: most people have none.
    openMail: async (login) => (await import('./triggers/imap.js')).openMail(login),
    env: (id) => commandEnv(rootOf(id)),
    address: webhookAddresses(session),
    computer: computerProbe,
    folderRefusal,
    // The daemon's start replays tasks, pull requests and plans: none of that is news.
    warmupMs: 20_000,
  };
}

/** The Linear key a project's board syncs with (none: it doesn't, or the board isn't up). */
function boardLinearKey(session: Session, projectId: string | undefined): string | undefined {
  try {
    return projectId ? syncOf(session).linearKey(projectId) : undefined;
  } catch {
    return undefined;
  }
}

/** The variables a whale finds here, by name, with the one its Linear trigger doesn't need while the board has the key. */
export const foundHere = (session: Session, env: Readonly<Record<string, string>>, projectId: string | undefined): Readonly<Record<string, string>> => (env[LINEAR_VARIABLE] === undefined && boardLinearKey(session, projectId) ? { ...env, [LINEAR_VARIABLE]: '' } : env);

/** A folder a sentinel may not watch: one that keeps secrets, or Beluga's own. */
function folderRefusal(folder: string): string | undefined {
  const dir = folderPath(folder, homedir());
  return isSecretHere(dir) || isSecretHere(path.join(dir, 'x')) ? `${path.basename(dir)} keeps private files: a whale can’t watch it` : undefined;
}

/** The address webhooks have here: the quick tunnel, or the way you chose (webhook-address.ts). */
function webhookAddresses(session: Session): ComputerAddresses {
  // Only when it's asked: most never use Tailscale.
  const tailscale = async () => new (await import('../../daemon/reach/tailscale.js')).TailscaleReach();
  return new ComputerAddresses({
    dir: belugaHome(),
    quick: cloudflareTunnel,
    ngrok: (url, port, onDied) => openNgrokAt(url, port, { onDied }),
    tailscale: { ask: async (args) => (await tailscale()).ask(args), self: async () => (await (await tailscale()).self()).name },
    postFromOutside,
    online: () => fetch('https://www.cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(8_000) }).then((r) => r.ok, () => false),
    log: (line) => console.warn(line),
  });
}

/** A Cloudflare quick tunnel to the webhook server, handed out once a post to its name came back. */
const cloudflareTunnel: WebhookTunnel = async (port, onDied, reaches) => {
  const t = await openTunnel('cloudflared', port, { onDied });
  if (!t) throw new Error('no tunnel');
  if (!(await waitForReach(t.publicUrl, reaches, 90_000))) {
    t.close();
    throw new Error('the tunnel never answered');
  }
  return { url: t.publicUrl, close: () => t.close() };
};

/** Your own Claude, asked in a conversation and waited for by its request (askAndWait's pattern, keyed by request). */
function ownClaude(session: Session, store: Store): SentinelClaude & { close(): void } {
  const waits = new Map<string, { readonly resolve: (text: string) => void; readonly reject: (err: Error) => void }>();
  const off = store.onAction((a) => {
    if (a.type !== 'agent_event') return;
    const w = waits.get(a.requestId);
    if (!w || !['done', 'error', 'denied'].includes(a.event)) return;
    waits.delete(a.requestId);
    if (a.event === 'done') w.resolve(a.text);
    else w.reject(new Error(a.text || a.event));
  });
  return {
    ask: (prompt, channel, shown, step) => session.askOwnClaude(prompt, channel, false, shown, undefined, undefined, step ? { member: accountOf(step) || undefined } : undefined),
    quietly: (prompt, channel, requestId, itself) => session.askOwnClaude(prompt, channel, false, false, requestId, undefined, { member: accountOf(itself) || undefined }),
    steps: (requestId) => {
      const { log } = store.getState();
      for (let i = log.length - 1; i >= 0; i--) {
        const l = log[i]!;
        if (l.type === 'agent' && l.requestId === requestId) return l.steps;
      }
      return [];
    },
    wait: (requestId) => new Promise<string>((resolve, reject) => void waits.set(requestId, { resolve, reject })),
    // The wait stays until the request ends (its done or error event), so the run can wait for it
    // before archiving its worktree; one that never says so is let go after a while.
    cancel: (requestId, note) => {
      const letGo = (): void => {
        const w = waits.get(requestId);
        if (!w) return;
        waits.delete(requestId);
        w.reject(new Error('Stopped'));
      };
      // Not running (any more): nothing to wait for.
      if (!session.host.cancelRun(requestId, note)) return letGo();
      const timer = setTimeout(letGo, 15_000);
      timer.unref?.();
    },
    close: () => {
      off();
      for (const w of waits.values()) w.reject(new Error('Beluga closed'));
      waits.clear();
    },
  };
}

/** Where a run's Claude works: quiet chats and worktrees (the window stays where it is), Your Mac's chats. */
export function sentinelPlaces(session: Session): SentinelPlaces | undefined {
  const ctl = session.workspaces;
  if (!ctl) return undefined;
  const hasThreads = (channel: string): boolean => channel.startsWith('ws:') && familyIds(ctl.manager.list.flatMap((p) => p.workspaces), channel.slice(3)).length > 0;
  return {
    hasThreads,
    projectChat: async (projectId, title) => {
      const ws = await ctl.newChat(projectId, title, undefined, { quiet: true });
      return ws ? { channel: `ws:${ws.id}`, workspaceId: ws.id } : undefined;
    },
    worktree: async (projectId, name) => {
      const ws = await ctl.startWorktree(projectId, '', (p, rule, project) => session.nameTask(p, rule, project), { quiet: true, name });
      return ws ? { channel: `ws:${ws.id}`, workspaceId: ws.id } : undefined;
    },
    macChat: (run) => {
      const mac = assistantOf(session);
      if (!mac) return undefined;
      // Beluga's own: never refused by your Open chats limit, never takes your tab (BLG-568); a run's on the agent its step chose.
      return { channel: assistantChannel(mac.newChat({ auto: true, ...(run?.agent ? { agent: run.agent } : {}) })) };
    },
    putAway: async (channel) => {
      if (channel.startsWith('ws:')) {
        const ws = ctl.manager.find(channel.slice(3));
        return !ws || ws.archived || ws.kind !== 'chat' || ctl.archive(ws.id, false, { quiet: true, auto: true });
      }
      const mac = assistantOf(session);
      const id = assistantChatOf(channel);
      const chats = mac?.chats();
      // Only one of Beluga's own, and never the one you have open.
      if (!mac || !id || !chats?.chats.some((c) => c.id === id && c.auto)) return true;
      if (chats.active === id) return false;
      await mac.deleteChat(id);
      return true;
    },
    deleteChat: async (channel) => {
      if (busyChannels(session.store.getState().log).has(channel)) session.host.stopRun(channel);
      if (channel.startsWith('ws:')) {
        const ws = ctl.manager.find(channel.slice(3));
        if (!ws || ws.kind !== 'chat') return 'deleted';
        // Its threads have work of their own (branches, worktrees): nobody asked to delete that, so all of it is archived.
        if (hasThreads(channel)) {
          if (!ws.archived && !(await ctl.archive(ws.id, false, { quiet: true }))) throw new Error(`Beluga could not archive “${ws.name}” with its threads`);
          return 'archived';
        }
        if (!(await ctl.remove(ws.id, { quiet: true }))) throw new Error(`Beluga could not delete “${ws.name}”`);
        return 'deleted';
      }
      const id = assistantChatOf(channel);
      if (id) await assistantOf(session)?.deleteChat(id);
      return 'deleted';
    },
    madeChanges: async (workspaceId) => {
      const ws = ctl.manager.find(workspaceId);
      if (!ws || ws.archived) return undefined;
      const s = await status(ws.path, ws.base).catch(() => undefined);
      return s ? s.ahead > 0 || s.changed > 0 : undefined;
    },
    archive: (workspaceId) => ctl.archive(workspaceId, false, { quiet: true, auto: true }),
    // A run's own chat or worktree (no one else's conversation): set outright, no handoff note.
    setAgent: (workspaceId, agent, effort) => {
      if (!ctl.manager.find(workspaceId)) return;
      ctl.manager.setAgent(workspaceId, agent);
      ctl.manager.setEffort(workspaceId, effort);
      void ctl.refresh();
    },
  };
}

const FAILED = new Set(['failure', 'error', 'cancelled', 'timed_out', 'action_required', 'startup_failure']);

/** A pull request as the merge gate reads it. */
export function prLook(pr: PullRequest): PrLook {
  const runs = pr.checkRuns ?? [];
  return {
    number: pr.number,
    url: pr.url,
    state: pr.state,
    draft: pr.draft,
    conflicts: Boolean(pr.conflicts),
    checks: pr.checks,
    failed: runs.filter((c) => c.state === 'completed' && FAILED.has(c.conclusion ?? '')).map((c) => c.name),
    count: runs.length,
    ...(pr.head ? { head: pr.head } : {}),
  };
}

/** GitHub through the workbench (its PR steps, its toasts and state) and gh. */
function github(session: Session, store: Store): SentinelGitHub {
  const bench = session.workbench;
  const ctl = session.workspaces;
  const live = (id: string | undefined) => {
    const ws = id ? ctl?.manager.find(id) : undefined;
    return ws && !ws.archived ? ws : undefined;
  };
  /** Where gh runs for a pull request: its worktree, else the project's main folder. */
  const dirOf = (where: PrPlace): string | undefined => live(where.workspaceId)?.path ?? store.getState().projects.find((p) => p.id === where.projectId)?.root;
  // A Plastic task's run: a Plastic review, its branch's changesets, a merge on the server.
  const plastic = plasticDeps(session);
  const onPlastic = plastic ? plasticPort(plastic) : undefined;
  const isPlastic = (id: string | undefined): boolean => Boolean(id && plastic?.task(id));
  const gh: SentinelGitHub = {
    openPr: async (workspaceId, opts) => {
      if (!bench) return 'pull requests need the Beluga app';
      const out = await bench.quickPr(workspaceId, opts.draft ? { draft: true } : {});
      const pr = store.getState().prs[workspaceId];
      if (!out.ok || !pr) return out.message || 'GitHub didn’t open the pull request';
      return { number: pr.number, url: pr.url };
    },
    look: async (where, number) => {
      const dir = dirOf(where);
      if (!dir) return 'its worktree and project are gone';
      const pr = await findPr(dir, String(number));
      return pr ? prLook(pr) : `GitHub has no pull request #${number} here (or gh isn’t set up: ${GH_SETUP})`;
    },
    review: async (where, pr) => {
      const ws = live(where.workspaceId);
      if (!ws) return undefined;
      const project = store.getState().projects.find((p) => p.id === ws.projectId);
      const base = (ws.base ?? project?.base ?? 'main').replace(/^origin\//, '');
      const title = store.getState().prs[ws.id]?.title;
      // The commit the reviewer diffs (HEAD here): the gate holds when it isn't the pull request's head.
      const head = (await git(ws.path, ['rev-parse', 'HEAD'], 5000).catch(() => '')).trim();
      const review = await session.reviewPr({ dir: ws.path, number: pr.number, base, ...(title ? { title } : {}) });
      return review ? { ...review, ...(head ? { head } : {}) } : undefined;
    },
    merge: async (where, pr, method, head) => {
      const ws = live(where.workspaceId);
      if (bench && ws && store.getState().prs[ws.id]) {
        const out = await bench.mergePr(ws.id, { method, deleteBranch: true, matchHead: head });
        return out.ok ? true : out.message;
      }
      const dir = dirOf(where);
      if (!dir) return 'its worktree and project are gone';
      await mergePr(dir, pr.number, { method, matchHead: head });
      return true;
    },
  };
  if (!onPlastic) return gh;
  return {
    openPr: (id, opts) => (isPlastic(id) ? onPlastic.openPr(id, opts) : gh.openPr(id, opts)),
    look: (where, n) => (isPlastic(where.workspaceId) ? onPlastic.look(where, n) : gh.look(where, n)),
    review: (where, pr) => (isPlastic(where.workspaceId) ? onPlastic.review(where, pr) : gh.review(where, pr)),
    merge: (where, pr, method, head) => (isPlastic(where.workspaceId) ? onPlastic.merge(where, pr, method, head) : gh.merge(where, pr, method, head)),
  };
}

/** The Beluga network's chats, as you: an error in words while it's off. */
function chat(session: Session, store: Store): SentinelChat {
  const net = () => store.getState().network;
  return {
    post: (to, text) => void networkOf(session).post(to, text),
    nameOf: (to) => (to.startsWith('dm:') ? net().friends.find((f) => f.peerId === to.slice(3))?.name : to.startsWith('group:') ? net().groups.find((g) => g.id === to.slice(6))?.name : undefined),
    friends: () => net().friends,
    shares: (to, peerId) => networkOf(session).shares(to, peerId),
    tell: (peerId, note) => void networkOf(session).sendDm(peerId, note),
    me: () => store.getState().self?.name ?? net().self?.name ?? 'A friend',
  };
}

/** Your own chats, woken by a sentinel (BLG-397): yours alone. */
function wake(session: Session, store: Store): SentinelWake {
  return {
    refusal: (to) => wakeRefusal(store.getState(), to),
    deliver: async (input) => (await session.host.chatSends.deliverFromSentinel({ sentinel: input.sentinel, run: input.run, step: input.step, channel: input.to, text: input.text })).messageId,
    wait: (messageId, ms, signal) => session.host.chatSends.outcome(messageId, ms, signal),
  };
}

/** A friend's Claude through the gateway, asked as you (their trust applies). */
function friends(session: Session): SentinelFriends {
  const need = () => {
    const gw = gatewayOf(session);
    if (!gw) throw new Error('asking a friend’s agent needs the Beluga network: turn it on in Settings › People & access');
    return gw;
  };
  return {
    ask: (input) => need().ask({ ...input, by: 'person' }).id,
    wait: async (id, ms) => {
      const t = await need().wait(id, Math.max(1, ms));
      return { state: t.state, final: isFinal(t.state), name: agentLabel(defaultAgentOf(session.store.getState().peers.find((p) => p.peerId === t.peerId)), t.peerName, false), ...(t.result?.summary ? { summary: t.result.summary } : {}), ...(t.result?.data !== undefined ? { data: t.result.data } : {}) };
    },
    cancel: (id) => {
      try {
        need().cancel(id);
      } catch {
        // It ended already.
      }
    },
  };
}
