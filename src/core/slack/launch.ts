import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ATTACHMENT_SCHEME, MAX_ATTACHMENT_BYTES, attachmentsDir } from '../attachments.js';
import { CHATS_PROJECT } from '../../workspaces/manager.js';
import { computerName } from '../computer-name.js';
import { belugaHome } from '../home.js';
import { watchNetwork } from '../network.js';
import type { Session } from '../session.js';
import { type Action, type LogItem, type Store, busyChannels, workEnded } from '../store.js';
import type { PullRequest } from '../work-store.js';
import type { Workspace } from '../../workspaces/types.js';
import { familyIds } from '../threads/family.js';
import { type EndingDeps, type Leaving, SlackEndings } from './endings.js';
import { type SlackEndKind, slackEndsOf, slackPlace, slackRootOf } from './offers.js';
import type { EndSummaries } from '../workspace-controller.js';
import type { SlackMsg } from './reactions.js';
import type { AgentEventKind } from '../../protocol.js';
import { chatLink } from '../../shared/chat-ref.js';
import { kindHereNow } from '../../machines/kind.js';
import { ownWorkOf } from '../../machines/own-work.js';
import type { Mesh } from '../../net/mesh/mesh.js';
import { slackFile } from './files.js';
import { findKeys } from '../../shared/key-detect.js';
import { SLACK_DONE_MAX, SlackTurns, answerOf, asksForReply, chatTranscript, endReply, openLink, shipLine, toMrkdwn, withPrs } from './report.js';
import { type SlackNet, SlackService } from './service.js';
import { existsSync } from 'node:fs';
import { demoSlack } from './demo-slack.js';
import { SlackWeb } from './web.js';
import { launchSlackWhales } from './whales/launch.js';
import { deviceId } from '../../companion/devices.js';
import { currentAsker, runAsAsker } from '../client-context.js';
import { machinesOf } from '../../machines/registry.js';
import { attachFactoryExtension, hostFactoriesOf, memberPolicyOf } from '../../factory/host.js';
import { memberAsksOf } from '../../factory/ask-member.js';
import type { FactorySlackHere } from './factory-mentions.js';
import { noteTurnBy } from '../../factory/turns.js';
import type { WhereComputer, WhereFactory } from './where.js';
import type { MentionRef, SlackMine } from './protocol.js';

/**
 * Start the Slack bot for the daemon (docs/slack.md): its tokens from ~/.beluga/slack.json, the
 * friends network for passing mentions on (when it's on), your computers for picking where one
 * starts, worktrees for the work, and the thread for what happened. The demo's Slack is a pretend one
 * (demo-slack.ts).
 */

/** Reports remembered as sent (one per run's end, per approval, per question). */
const KEEP_SENT = 500;

const all = new WeakMap<object, SlackService>();
export const slackOf = (session: object): SlackService | undefined => all.get(session);
export function needSlack(session: object): SlackService {
  const s = all.get(session);
  if (!s) throw new Error('Slack lives in the Beluga desktop app (its daemon)');
  return s;
}

const allEndings = new WeakMap<object, SlackEndings>();
/** The summaries Slack threads get when their chats end. */
export const endingsOf = (session: object): SlackEndings | undefined => allEndings.get(session);

export function launchSlack(host: { readonly session: Session; readonly store: Store; readonly demo: boolean }): () => void {
  const { session, store } = host;
  let mesh: Mesh | undefined;
  const net = (): SlackNet | undefined => {
    const m = mesh;
    if (!m) return undefined;
    return {
      peerId: m.peerId,
      address: m.deviceAddress,
      myName: () => m.summary().self?.name ?? computerName(),
      isFriend: (p) => m.isFriend(p),
      friendName: (p) => m.summary().friends.find((f) => f.peerId === p)?.name,
      send: (p, frame) => m.sendSlack(p, frame),
      sendOwn: (channel, payload, to) => m.sendOwn(channel, payload, to),
      invite: async () => {
        const link = (await m.createInvite({ ttlMs: 60 * 60_000 })).link;
        if (!link) throw new Error('No invitation link');
        return link;
      },
      accept: async (link) => {
        const a = await m.accept(link);
        if (a.kind !== 'friend') throw new Error('That isn’t a friend invitation');
        return a.peerId;
      },
      removeFriend: (p) => m.removeFriend(p),
      pick: (project) => pickHere(session, m.deviceAddress, project),
    };
  };
  const projects = (): string[] => slackProjects(store.getState().projects);
  // The session's id, never the network's: a factory locked to its tailnet runs with the network off, and its chats end and have links all the same.
  const linkOf = (chat: string): string | undefined => chatLink({ owner: session.selfId, channel: chat });
  const turns = new SlackTurns(KEEP_SENT);
  // This Beluga is a factory: its members' mentions run here (factory-mentions.ts).
  const factory = host.demo || !existsSync(path.join(belugaHome(), 'factory', 'factory.json')) ? undefined : factorySlack(session, turns);
  // The demo's Slack answers without the network.
  const demo = host.demo ? demoSlack() : undefined;
  // A factory's whales are its members', so none has a Slack user from there.
  const whales = factory ? undefined : launchSlackWhales({ session, store, demo, slack: () => service.here(), sendOwn: (channel, payload, to) => void mesh?.sendOwn(channel, payload, to) });
  const service: SlackService = new SlackService({
    ...(demo ? { seed: demo.seed, web: (token: string) => new SlackWeb(token, demo.web), connect: demo.connect } : {}),
    ...(whales ? { whales: whales.port } : {}),
    dispatch: (action) => store.dispatch(action),
    file: host.demo ? null : slackFile(belugaHome()),
    net,
    projects,
    origins: () => Object.fromEntries(store.getState().projects.filter(isRealProject).flatMap((p) => (p.origin ? [[p.name, p.origin]] : []))),
    start: async (project, brief, ask, msg, where) => {
      const ctl = session.workspaces;
      const p = store.getState().projects.find((x) => x.name === project && isRealProject(x));
      if (!ctl || !p) throw new Error(`${project} isn’t a project here`);
      const ws = await ctl.startWorktree(p.id, brief, (_prompt, rule, proj) => session.nameTask(ask || _prompt, rule, proj), { quiet: true, nameLater: true });
      if (ws) {
        ctl.manager.setFromSlack(ws.id, where);
        turns.started(`ws:${ws.id}`, msg);
      }
      return ws ? `ws:${ws.id}` : undefined;
    },
    // An ask for no project: a plain chat, your own agent with Beluga's tools (Your Mac's, when they're in Chats).
    chat: async (brief, ask, msg, where) => {
      const ctl = session.workspaces;
      if (!ctl) throw new Error('Chats need the Beluga app');
      const ws = await ctl.startChat(CHATS_PROJECT, brief, undefined, { quiet: true, title: ask || brief });
      if (ws) {
        ctl.manager.setFromSlack(ws.id, where);
        turns.started(`ws:${ws.id}`, msg);
      }
      return ws ? `ws:${ws.id}` : undefined;
    },
    saveImage: (bytes, ext) => saveSlackImage(session.selfId, bytes, ext),
    maxImageBytes: MAX_ATTACHMENT_BYTES,
    follow: (chat, text, msg, ask) => {
      const ws = session.workspaces?.manager.find(chat.replace(/^ws:/, ''));
      // One on its way out, its summary being written, takes nothing more: the mention starts a chat of its own.
      if (!ws || ws.archived || session.workspaces?.isLeaving(ws.id)) return false;
      // On a factory: only work this member may write in. Else their mention starts a chat of their own.
      const asker = factory ? currentAsker() : undefined;
      if (factory && !(asker?.kind === 'member' && memberPolicyOf(session)?.mayPostIn?.(asker.id, ws.id))) return false;
      if (factory) noteTurnBy(session, chat);
      // Their words, on a factory: the turn acts for them, whoever's turn was last there.
      const id = session.askOwnClaude(text, chat, false, true, undefined, undefined, asker ? { member: asker.id } : undefined);
      if (id) turns.asked(chat, id, msg, asksForReply(ask));
      return id !== undefined;
    },
    chatLink: linkOf,
    unsaid: (chat, why) => store.dispatch({ type: 'system', level: 'warn', channel: chat, text: `The answer didn’t reach the Slack thread: ${why}` }),
    computer: () => (factory ? factory.name() : computerName()),
    kind: () => (factory ? 'server' : kindHereNow()?.kind === 'macbook' ? 'laptop' : 'desktop'),
    factories: () => memberOf(session),
    // With the friends network down this computer still is one, and on (BLG-1774).
    computers: () => (mesh ? computersOf(mesh) : factory ? [] : [{ address: '', name: computerName(), on: true }]),
    handOff: async (fid, m) => void (await onFactory(session, fid, 'factory.slack.take', { team: m.team, channel: m.channel, ts: m.ts, ...(m.thread ? { thread: m.thread } : {}), user: m.user })),
    slackFactories: () => (factory ? [] : (store.getState().factories ?? []).flatMap((f) => (f.online && f.slack.teamId ? [{ id: f.id, name: f.name, team: f.slack.teamId, listening: f.slack.listening === true }] : []))),
    tellFactory: async (fid, mine) => (await onFactory(session, fid, 'factory.slack.mine', mine)) === true,
    ...(factory ? { factoryHere: factory } : {}),
  });
  if (factory) attachFactoryExtension(session, slackOnFactory(service, factory), 'slack');

  // A factory you're in came, went, or started or stopped listening to Slack (BLG-1783).
  const offFactories = store.onAction((action) => {
    if (action.type === 'factories') service.factoriesChanged();
  });

  const onSlack = (from: string, payload: unknown): void => service.heardFriend(from, payload);
  const onOwn = (e: { readonly from: string; readonly channel: string; readonly payload: unknown }): void => void (whales?.service.heardOwn(e.channel, e.payload) || service.heardOwn(e.from, e.channel, e.payload));
  const onSibling = (e: { readonly address: string; readonly up: boolean }): void => {
    if (!e.up) return;
    service.sibling(e.address);
    whales?.service.sibling(e.address);
  };
  const unwatch = watchNetwork(session, (svc) => {
    if (mesh) {
      mesh.off('slack', onSlack);
      mesh.off('own', onOwn);
      mesh.off('sibling', onSibling);
    }
    mesh = svc?.mesh;
    if (!mesh) return;
    mesh.on('slack', onSlack);
    mesh.on('own', onOwn);
    mesh.on('sibling', onSibling);
    service.networkUp();
  });

  const endings = new SlackEndings(endingDeps(session, store, service, linkOf, host.demo));
  const offReports = reportBack(store, service, turns, {
    selfId: () => session.selfId,
    linkOf,
    endings,
  });
  all.set(session, service);
  allEndings.set(session, endings);
  // Nobody at a factory can answer for a member, so nothing is asked there.
  const offEndings = factory ? undefined : session.workspaces?.setEndSummaries(endSummaries(session, service, endings));
  service.start();
  whales?.start();
  const offResume = whenProjectsLoaded(store, () => endings.resume((leaving) => leaveAgain(session, leaving)));
  return () => {
    offResume();
    offFactories();
    offEndings?.();
    allEndings.delete(session);
    offReports();
    unwatch();
    if (mesh) {
      mesh.off('slack', onSlack);
      mesh.off('own', onOwn);
      mesh.off('sibling', onSibling);
    }
    whales?.stop();
    service.stop();
    if (factory) attachFactoryExtension(session, undefined, 'slack');
    all.delete(session);
  };
}

/** A project with a folder of its own: never Chats (the sidebar's no-project chats), which has no root for a worktree. */
export const isRealProject = (p: { readonly id: string; readonly root: string }): boolean => p.id !== CHATS_PROJECT && Boolean(p.root);

/** The projects a Slack mention can go to, by name. */
export const slackProjects = (projects: readonly { readonly id: string; readonly name: string; readonly root: string }[]): string[] => projects.filter(isRealProject).map((p) => p.name);

/** A thread's image in the attachments folder, linked so your agent gets the picture (attachments.ts linkedImages). */
async function saveSlackImage(selfId: string, bytes: Uint8Array, ext: 'png' | 'jpg' | 'gif' | 'webp'): Promise<string> {
  const dir = attachmentsDir();
  await mkdir(dir, { recursive: true });
  const file = `slack-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.${ext}`;
  await writeFile(path.join(dir, file), bytes, { mode: 0o600 });
  return `${ATTACHMENT_SCHEME}${selfId}/${file}`;
}

/** Which of your computers a mention for `project` starts on (the rule friends' asks follow: machines/own-work.ts). */
function pickHere(session: Session, self: string, project?: string): string {
  return ownWorkOf(session)?.askTarget(project) ?? self;
}

/** Runs that end a Slack ask, and how its reaction ends. */
const ENDS: Readonly<Partial<Record<AgentEventKind, 'done' | 'failed'>>> = { done: 'done', error: 'failed', denied: 'failed' };
/** Run events that mean Claude is at work again (after an approval or an answer). */
const AT_WORK: ReadonlySet<AgentEventKind> = new Set(['started', 'text', 'tool', 'progress']);
/** Every workspace on disk, also one on its way out: the store's lists let that one go at once. */
const everyWorkspace = (session: Session): Workspace[] => session.workspaces?.manager.list.flatMap((p) => p.workspaces) ?? [];

/** What the summaries at a chat's end read and do in the daemon. */
function endingDeps(session: Session, store: Store, service: SlackService, linkOf: (chat: string) => string | undefined, demo: boolean): EndingDeps {
  const nameOf = (chat: string): string => everyWorkspace(session).find((w) => `ws:${w.id}` === chat)?.name ?? 'this chat';
  return {
    file: demo ? null : path.join(belugaHome(), 'slack-endings.json'),
    offered: (chat) => service.endOffered(chat),
    agreed: (chat) => service.endAgreed(chat),
    settle: (chat, answer) => service.setEnd(chat, answer),
    threadOf: (chat) => service.threadOf(chat),
    read: (chat) => familyTranscript(session, store, chat),
    write: async (job) => {
      const written = await session.slackSummary(`${job.lead}\n\n${job.content}`).catch(() => undefined);
      // The lead is Slack's markup already.
      return withPrs(toMrkdwn(safeAnswer(written ?? '')) || job.lead, prsOf(store, job.chat, everyWorkspace(session)));
    },
    post: (job) => {
      const link = job.leaving?.how === 'delete' ? undefined : linkOf(job.chat);
      return service.postEnd(job.where, `${job.text}${link ? `\n${openLink(link, service.ownerName())}` : ''}`, job.id);
    },
    inThread: (job) => service.hasEnd(job.where, job.id, job.sentAt),
    ask: async (chat, what, channel, signal) => {
      const to = slackPlace(everyWorkspace(session), chat);
      const detail = what === 'merge' ? 'Beluga reads the chat, writes a short summary and posts it in the thread.' : `Beluga reads the chat, writes a short summary and posts it in the thread. Then it ${what}s the chat. Skip ${what}s it now.`;
      return (await session.host.ask('request', `Send a summary of “${nameOf(chat)}” to ${to}?`, detail, undefined, channel, { once: true, signal, words: { yes: 'Send', no: 'Skip' } })) !== 'no';
    },
    failed: (job, why) => {
      const stays = job.leaving && everyWorkspace(session).some((w) => w.id === job.leaving!.id);
      const text = `The summary didn’t reach ${slackPlace(everyWorkspace(session), job.chat)}: ${why.replace(/\.$/, '')}.${stays ? ` So the chat wasn’t ${job.leaving!.how}d: ${job.leaving!.how} it again to try once more, or without a summary.` : ''}`;
      const here = everyWorkspace(session).some((w) => `ws:${w.id}` === job.chat);
      if (here) {
        session.workspaces?.ensureLoaded(job.chat.slice(3));
        store.dispatch({ type: 'system', level: 'warn', channel: job.chat, text });
      }
      session.notifier.notify({ kind: 'problems', title: 'A Slack summary wasn’t sent', body: text, ...(here ? { channel: job.chat } : {}) });
    },
  };
}

/** The controller's questions about a workspace, as the Slack chats that end with it. */
function endSummaries(session: Session, service: SlackService, endings: SlackEndings): EndSummaries {
  const threaded = (chat: string): boolean => service.threadOf(chat) !== undefined;
  const going = (id: string): string[] => slackEndsOf(everyWorkspace(session), [id], 'archive', threaded);
  return {
    ask: (id, what, channel) => endings.ask(slackEndsOf(everyWorkspace(session), [id], what, threaded), what, channel ?? `ws:${id}`),
    waiting: (id) => endings.waiting(going(id)),
    beforeLeaving: (leaving) => endings.beforeLeaving(going(leaving.id), leaving),
    left: (ids, went) => endings.left(ids.map((id) => `ws:${id}`), went),
    notDone: (id, what) => endings.notDone(slackEndsOf(everyWorkspace(session), [id], what, threaded)),
  };
}

/** After a restart: archive or delete a chat again whose summary was under way. Undefined: it is gone already. */
function leaveAgain(session: Session, { id, how, told }: Leaving): Promise<unknown> | undefined {
  const ctl = session.workspaces;
  const ws = ctl?.manager.find(id);
  if (!ctl || !ws || (how === 'archive' && ws.archived)) return undefined;
  return how === 'archive' ? ctl.archive(id, false, { quiet: true }) : ctl.remove(id, { quiet: true, told });
}

/** Run `then` once, when the projects are in. → stop. */
function whenProjectsLoaded(store: Store, then: () => void): () => void {
  if (store.getState().projectsLoaded) return then(), () => undefined;
  const off = store.subscribe(() => {
    if (!store.getState().projectsLoaded) return;
    off();
    then();
  });
  return off;
}

/** A chat's work with its threads', oldest first: from the log, and from disk for what isn't open now. */
function familyTranscript(session: Session, store: Store, chat: string): string {
  const id = chat.slice(3);
  const ids = [id, ...familyIds(everyWorkspace(session), id)];
  const channels = new Set(ids.map((x) => `ws:${x}`));
  const live = store.getState().log.filter((l) => channels.has(l.channel));
  const known = new Set(live.map((l) => l.id));
  const saved = ids.flatMap((x) => session.workspaces?.savedHistory(x) ?? []).filter((l) => !known.has(l.id));
  return chatTranscript([...saved, ...live].sort((a, b) => a.ts - b.ts), channels);
}

/** At most this many pull requests are linked under a summary. */
const PRS_SHOWN = 3;

/** The pull requests of a chat's work and its threads' (one that was closed isn't its result). */
function prsOf(store: Store, chat: string, all: readonly Workspace[]): PullRequest[] {
  const { prs } = store.getState();
  const id = chat.slice(3);
  const found = [id, ...familyIds(all, id)].flatMap((x) => prs[x] ?? []).filter((p) => p.state !== 'CLOSED');
  return [...new Map(found.map((p) => [p.url, p])).values()].slice(0, PRS_SHOWN);
}

/** What reportBack needs from the daemon besides the store. */
interface ReportDeps {
  readonly selfId: () => string;
  readonly linkOf: (chat: string) => string | undefined;
  /** The summaries at a chat's end: what was agreed to, and the card for what nobody was asked about. */
  readonly endings: SlackEndings;
}

/** Every workspace here. */
const allWorkspaces = (store: Store): Workspace[] => store.getState().projects.flatMap((p) => p.workspaces);

/** Whether a thread or worktree under `chat` still works (its summary waits for them). */
function familyBusy(store: Store, chat: string): boolean {
  if (!chat.startsWith('ws:')) return false;
  const busy = busyChannels(store.getState().log);
  return familyIds(allWorkspaces(store), chat.slice(3)).some((id) => busy.has(`ws:${id}`));
}

/** Claude's newest answer in a chat or any thread under it (the work's result, wherever it was done). */
function newestAnswer(store: Store, chat: string): string {
  const here = new Set([chat, ...familyIds(allWorkspaces(store), chat.slice(3)).map((id) => `ws:${id}`)]);
  const log = store.getState().log;
  for (let i = log.length - 1; i >= 0; i--) {
    const l = log[i]!;
    if (l.type === 'agent' && here.has(l.channel) && l.text.trim()) return l.text;
  }
  return '';
}

/** A thread finished under a chat whose summary waits: how long the chat gets to start its own run with the result. */
const SETTLE_MS = 20_000;

/** A thread anyone in the channel reads never gets a key: an answer that holds one stays in Beluga. */
const safeAnswer = (answer: string): string => (findKeys(answer).length === 0 && !/PRIVATE KEY-----/.test(answer) ? answer : '');

/**
 * A chat started from Slack keeps its thread quiet (docs/slack.md). One reaction on the ask moves
 * from working to needs you to done or failed. The first ask gets a short summary when its work is
 * done (after the threads it started). After that nothing goes on its own (a later mention that asks
 * for a reply in words still gets one). A summary at the end of the work is endings.ts: asked before a
 * merge, an archive or a delete. A merge nobody could be asked about first (on GitHub, from the phone)
 * is asked about here, in the chat it merged in, which is still there. → stop.
 */
function reportBack(store: Store, service: SlackService, turns: SlackTurns, deps: ReportDeps): () => void {
  const sent = new Set<string>();
  const once = (key: string): boolean => {
    if (sent.has(key)) return false;
    sent.add(key);
    if (sent.size > KEEP_SENT) sent.delete(sent.values().next().value!);
    return true;
  };
  const waitsForYou = (chat: string | undefined): void => {
    // Only while an ask from Slack is open: a turn you asked in Beluga waits in Beluga. The reaction says it; the thread hears nothing.
    const msg = chat ? turns.current(chat) : undefined;
    if (msg) void service.reactions.set(msg, 'needsYou');
  };
  /** The first ask's summary: now, or once the threads it started are done. */
  const firstSummary = (chat: string, msg: SlackMsg, end: 'done' | 'failed', answer: string): void => {
    if (end === 'done' && familyBusy(store, chat)) {
      turns.wait(chat, msg);
      void service.reactions.set(msg, 'working');
      return;
    }
    void service.reactions.set(msg, end);
    const text = endReply(end === 'done' ? 'done' : 'error', safeAnswer(answer), deps.linkOf(chat), service.ownerName(), SLACK_DONE_MAX);
    void service.report(chat, end === 'done' ? withPrs(text, prsOf(store, chat, allWorkspaces(store))) : text);
  };
  /**
   * A run ended somewhere under a chat whose first summary waits: send it once nothing there works.
   * A thread's end usually wakes its chat with the result, so it waits a little for that run first.
   */
  const settleWaiting = (channel: string): void => {
    if (!turns.isWaiting()) return;
    const chat = slackRootOf(allWorkspaces(store), channel, (c) => turns.isWaiting(c));
    if (!chat) return;
    const settle = (): void => {
      if (!turns.isWaiting(chat) || familyBusy(store, chat) || busyChannels(store.getState().log).has(chat)) return;
      const msg = turns.takeWaiting(chat);
      if (msg) firstSummary(chat, msg, 'done', newestAnswer(store, chat));
    };
    if (channel === chat) settle();
    else setTimeout(settle, SETTLE_MS).unref?.();
  };
  const offActions = store.onAction((action: Action) => {
    if (action.type === 'agent_event' && action.owner === deps.selfId() && action.channel) {
      const chat = action.channel;
      const end = ENDS[action.event];
      if (!end) {
        const msg = AT_WORK.has(action.event) && service.threadOf(chat) ? turns.current(chat) : undefined;
        if (msg) void service.reactions.resume(msg);
        return;
      }
      const log = store.getState().log;
      if (!workEnded(log, chat, action.requestId, action.text)) return;
      const ask = service.threadOf(chat) ? turns.ended(chat, action.requestId) : undefined;
      if (!ask || !once(`run:${action.requestId}`)) return void queueMicrotask(() => settleWaiting(chat));
      const answer = end === 'done' ? answerOf(log, chat, action.requestId, action.text) : '';
      if (ask.first) return void queueMicrotask(() => firstSummary(chat, ask.msg, end, answer));
      void service.reactions.set(ask.msg, end);
      // A later mention that asked for a reply in words gets it; the others stay in Beluga.
      if (end === 'done' && ask.wantsReply) void service.report(chat, endReply('done', safeAnswer(answer), deps.linkOf(chat), service.ownerName()));
    } else if (action.type === 'approval_add') {
      waitsForYou(action.approval.channel);
    } else if (action.type === 'question_add') {
      waitsForYou(action.question.channel);
    } else if (action.type === 'system' && action.channel && action.merged) {
      const chat = slackRootOf(allWorkspaces(store), action.channel, (c) => service.threadOf(c) !== undefined);
      if (!chat || !once(`merged:${action.channel}:${action.merged.number ?? action.merged.into}`)) return;
      const lead = shipLine({ merged: action.merged }) ?? 'Merged.';
      const asked = deps.endings.ask([chat], 'merge', action.channel);
      if (asked) void asked.then(() => deps.endings.merged(chat, lead));
      else deps.endings.merged(chat, lead);
    }
  });
  return () => {
    offActions();
  };
}

/** The factories you're a member of, for where a mention runs (where.ts). */
function memberOf(session: Session): WhereFactory[] {
  return (machinesOf(session)?.factories() ?? []).map((r) => ({ id: r.cert.device, name: r.name.slice(0, 80), ...(r.lastSeen !== undefined ? { usedAt: r.lastSeen } : {}) }));
}

/** Your computers and which are on (linked now): this one by name, the others as your network knows them. */
function computersOf(mesh: Mesh): WhereComputer[] {
  return mesh.ownDevices().map((d) => ({ address: d.address, name: d.self ? computerName() : 'your other computer', on: d.self || d.linked }));
}

/** One Slack call on a factory you're in, over your link to it: a mention handed over, or what it may know of you. */
async function onFactory(session: Session, fid: string, method: 'factory.slack.take' | 'factory.slack.mine', what: MentionRef | SlackMine): Promise<unknown> {
  const machines = machinesOf(session);
  const record = machines?.factories().find((r) => r.cert.device === fid);
  if (!machines || !record) throw new Error('You aren’t in that factory');
  return machines.callFactory(deviceId(record.cert), method, [fid, what]);
}

/** The factory here, as the Slack bot sees it: its members, chats owned by them, and its queue. */
export function factorySlack(session: Session, turns: SlackTurns): FactorySlackHere {
  // The host's view, never factoriesOf: that runs this extension's view, which reads `id` (BLG-1621).
  const view = (): ReturnType<typeof hostFactoriesOf>[number] | undefined => hostFactoriesOf(session)[0];
  return {
    get id() {
      return view()?.id ?? '';
    },
    name: () => view()?.name ?? computerName(),
    member: (peer) => {
      const m = view()?.members.find((x) => x.peerId === peer);
      return m ? { id: m.peerId, name: m.name } : undefined;
    },
    // The member asks: the chat is theirs (askedBy), Open, and runs with their default Runs With here.
    start: async (owner, brief, ask, msg, where) => {
      const ctl = session.workspaces;
      if (!ctl) throw new Error('Chats need the Beluga app');
      const ws = await runAsAsker({ kind: 'member', id: owner.id, name: owner.name }, () => ctl.startChat(CHATS_PROJECT, brief, undefined, { quiet: true, title: ask || brief }));
      if (ws) {
        ctl.manager.setFromSlack(ws.id, where);
        turns.started(`ws:${ws.id}`, msg);
      }
      return ws ? `ws:${ws.id}` : undefined;
    },
    mention: async (member, ask) => (await memberAsksOf(session)?.mention(member, ask)) ?? 'none',
    linked: () => (view()?.members ?? []).map((m) => m.peerId).filter((p) => memberAsksOf(session)?.computers(p).length),
    queue: (chat) => view()?.queue.find((q) => q.id === chat && q.state === 'queued')?.position,
  };
}

/** `factory.slack.*` on the factory here: a mention handed over (by the member the door says), disconnect, and its view. */
export function slackOnFactory(service: SlackService, factory: FactorySlackHere): import('../../factory/host.js').FactoryExtension {
  return {
    handles: (method) => method === 'factory.slack.take' || method === 'factory.slack.mine' || method === 'factory.slack.disconnect',
    call: async (method, args) => {
      if (method === 'factory.slack.disconnect') return service.disconnect();
      const by = currentAsker();
      const asker = by?.kind === 'member' ? by.id : undefined;
      if (method === 'factory.slack.mine') return service.factoryLearn(args[1] as SlackMine, asker);
      const result = await service.factoryTake(args[1] as MentionRef, asker);
      return { result };
    },
    view: (v) => (v.id === factory.id ? { ...v, slack: service.factorySlackView() } : v),
  };
}
