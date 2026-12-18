import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ATTACHMENT_SCHEME, MAX_ATTACHMENT_BYTES, attachmentsDir } from '../attachments.js';
import { CHATS_PROJECT } from '../../workspaces/manager.js';
import { computerName } from '../computer-name.js';
import { belugaHome } from '../home.js';
import { watchNetwork } from '../network.js';
import type { Session } from '../session.js';
import { type Action, type Store, workEnded } from '../store.js';
import type { AgentEventKind } from '../../protocol.js';
import { chatLink } from '../../shared/chat-ref.js';
import { kindHereNow } from '../../machines/kind.js';
import { ownWorkOf } from '../../machines/own-work.js';
import type { Mesh } from '../../net/mesh/mesh.js';
import { slackFile } from './files.js';
import { type ComputerHere, pickComputer } from './pick.js';
import { findKeys } from '../../shared/key-detect.js';
import { SlackTurns, answerOf, endReply, shipLine } from './report.js';
import { type SlackNet, SlackService } from './service.js';

/**
 * Start the Slack bot for the daemon (docs/slack.md): its tokens from ~/.beluga/slack.json, the
 * friends network for passing mentions on (when it's on), your computers for picking where one
 * starts, worktrees for the work, and the thread for what happened. The demo keeps it off: it has
 * no Slack.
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
  const projects = (): string[] => store.getState().projects.map((p) => p.name);
  const turns = new SlackTurns(KEEP_SENT);
  const service = new SlackService({
    dispatch: (action) => store.dispatch(action),
    file: host.demo ? null : slackFile(belugaHome()),
    net,
    projects,
    start: async (project, brief, ask, msg, where) => {
      const ctl = session.workspaces;
      const p = store.getState().projects.find((x) => x.name === project);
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
    follow: (chat, text, msg) => {
      const ws = session.workspaces?.manager.find(chat.replace(/^ws:/, ''));
      if (!ws || ws.archived) return false;
      const id = session.askOwnClaude(text, chat);
      if (id) turns.asked(chat, id, msg);
      return id !== undefined;
    },
    chatLink: (chat) => (mesh ? chatLink({ owner: mesh.peerId, channel: chat }) : undefined),
    computer: () => computerName(),
    kind: () => (kindHereNow()?.kind === 'macbook' ? 'laptop' : 'desktop'),
  });

  const onSlack = (from: string, payload: unknown): void => service.heardFriend(from, payload);
  const onOwn = (e: { readonly from: string; readonly channel: string; readonly payload: unknown }): void => void service.heardOwn(e.from, e.channel, e.payload);
  const onSibling = (e: { readonly address: string; readonly up: boolean }): void => {
    if (e.up) service.sibling(e.address);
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

  const offReports = reportBack(store, () => mesh?.peerId ?? '', service, turns, (chat) => (mesh ? chatLink({ owner: mesh.peerId, channel: chat }) : undefined));
  all.set(session, service);
  service.start();
  return () => {
    offReports();
    unwatch();
    if (mesh) {
      mesh.off('slack', onSlack);
      mesh.off('own', onOwn);
      mesh.off('sibling', onSibling);
    }
    service.stop();
    all.delete(session);
  };
}

/** A thread's image in the attachments folder, linked so your agent gets the picture (attachments.ts linkedImages). */
async function saveSlackImage(selfId: string, bytes: Uint8Array, ext: 'png' | 'jpg' | 'gif' | 'webp'): Promise<string> {
  const dir = attachmentsDir();
  await mkdir(dir, { recursive: true });
  const file = `slack-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.${ext}`;
  await writeFile(path.join(dir, file), bytes, { mode: 0o600 });
  return `${ATTACHMENT_SCHEME}${selfId}/${file}`;
}

/** Which of your computers a mention for `project` starts on (pick.ts over what your computers said). */
function pickHere(session: Session, self: string, project?: string): string {
  const own = ownWorkOf(session);
  if (!own) return self;
  const here = own.here();
  const me: ComputerHere = { address: self, projects: here.projects, used: here.used };
  const others: ComputerHere[] = [...own.heardFrom()].map(([address, h]) => ({ address, projects: h.projects, used: h.used }));
  return pickComputer({ self: me, others, project, fallback: own.askTarget(project) });
}

/** Runs that end a Slack ask, and how its reaction ends. */
const ENDS: Readonly<Partial<Record<AgentEventKind, 'done' | 'failed'>>> = { done: 'done', error: 'failed', denied: 'failed' };
/** Run events that mean Claude is at work again (after an approval or an answer). */
const AT_WORK: ReadonlySet<AgentEventKind> = new Set(['started', 'text', 'tool', 'progress']);

/**
 * A chat started from Slack shows its progress there (docs/slack.md): one reaction on the ask that
 * moves from working to needs you to done or failed, Claude's answer in the thread when an ask from
 * Slack ends, a word when it waits for you, and when its pull request opens or merges. → stop.
 */
function reportBack(store: Store, selfId: () => string, service: SlackService, turns: SlackTurns, linkOf: (chat: string) => string | undefined): () => void {
  const sent = new Set<string>();
  const once = (key: string): boolean => {
    if (sent.has(key)) return false;
    sent.add(key);
    if (sent.size > KEEP_SENT) sent.delete(sent.values().next().value!);
    return true;
  };
  const waitsForYou = (chat: string | undefined, key: string, words: string): void => {
    // Only while an ask from Slack is open: a turn you asked in Beluga waits in Beluga.
    const msg = chat ? turns.current(chat) : undefined;
    if (!chat || !msg || !once(key)) return;
    void service.reactions.set(msg, 'needsYou');
    void service.report(chat, words);
  };
  return store.onAction((action: Action) => {
    if (action.type === 'agent_event' && action.owner === selfId() && action.channel && service.threadOf(action.channel)) {
      const chat = action.channel;
      const end = ENDS[action.event];
      if (!end) {
        const msg = AT_WORK.has(action.event) ? turns.current(chat) : undefined;
        if (msg) void service.reactions.resume(msg);
        return;
      }
      const log = store.getState().log;
      // Only a turn asked from Slack answers there: one you asked in Beluga stays in Beluga.
      if (!workEnded(log, chat, action.requestId, action.text)) return;
      const msg = turns.ended(chat, action.requestId);
      if (!msg || !once(`run:${action.requestId}`)) return;
      void service.reactions.set(msg, end);
      const answer = end === 'done' ? answerOf(log, chat, action.requestId, action.text) : '';
      // A thread anyone in the channel reads never gets a key: one in the answer keeps it in Beluga.
      const safe = findKeys(answer).length === 0 && !/PRIVATE KEY-----/.test(answer);
      void service.report(chat, endReply(end === 'done' ? 'done' : 'error', safe ? answer : '', linkOf(chat)));
    } else if (action.type === 'approval_add') {
      waitsForYou(action.approval.channel, `ok:${action.approval.id}`, 'Waiting for an approval in Beluga.');
    } else if (action.type === 'question_add') {
      waitsForYou(action.question.channel, `q:${action.question.qid}`, action.question.question.kind === 'plan' ? 'Its plan waits for approval in Beluga.' : 'Waiting for an answer in Beluga.');
    } else if (action.type === 'system' && action.channel && (action.shipped || action.merged) && service.threadOf(action.channel)) {
      const words = shipLine(action);
      if (words && once(`ship:${action.channel}:${words}`)) void service.report(action.channel, words);
    }
  });
}
