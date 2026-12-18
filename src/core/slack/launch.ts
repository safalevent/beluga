import { computerName } from '../computer-name.js';
import { belugaHome } from '../home.js';
import { watchNetwork } from '../network.js';
import type { Session } from '../session.js';
import { type Action, type Store, workEnded } from '../store.js';
import { chatLink } from '../../shared/chat-ref.js';
import { kindHereNow } from '../../machines/kind.js';
import { ownWorkOf } from '../../machines/own-work.js';
import type { Mesh } from '../../net/mesh/mesh.js';
import { slackFile } from './files.js';
import { type ComputerHere, pickComputer } from './pick.js';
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
  const service = new SlackService({
    dispatch: (action) => store.dispatch(action),
    file: host.demo ? null : slackFile(belugaHome()),
    net,
    projects,
    start: async (project, brief, ask) => {
      const ctl = session.workspaces;
      const p = store.getState().projects.find((x) => x.name === project);
      if (!ctl || !p) throw new Error(`${project} isn’t a project here`);
      const ws = await ctl.startWorktree(p.id, brief, (_prompt, rule, proj) => session.nameTask(ask || _prompt, rule, proj), { quiet: true, nameLater: true });
      return ws ? `ws:${ws.id}` : undefined;
    },
    follow: (chat, text) => {
      const ws = session.workspaces?.manager.find(chat.replace(/^ws:/, ''));
      if (!ws || ws.archived) return false;
      return session.askOwnClaude(text, chat) !== undefined;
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

  const offReports = reportBack(store, () => mesh?.peerId ?? '', service);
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

/** Which of your computers a mention for `project` starts on (pick.ts over what your computers said). */
function pickHere(session: Session, self: string, project?: string): string {
  const own = ownWorkOf(session);
  if (!own) return self;
  const here = own.here();
  const me: ComputerHere = { address: self, projects: here.projects, used: here.used };
  const others: ComputerHere[] = [...own.heardFrom()].map(([address, h]) => ({ address, projects: h.projects, used: h.used }));
  return pickComputer({ self: me, others, project, fallback: own.askTarget(project) });
}

/** A chat started from Slack says in its thread when its run ends or waits for you. → stop. */
function reportBack(store: Store, selfId: () => string, service: SlackService): () => void {
  const sent = new Set<string>();
  const once = (key: string): boolean => {
    if (sent.has(key)) return false;
    sent.add(key);
    if (sent.size > KEEP_SENT) sent.delete(sent.values().next().value!);
    return true;
  };
  return store.onAction((action: Action) => {
    if (action.type === 'agent_event' && (action.event === 'done' || action.event === 'error') && action.owner === selfId()) {
      const chat = action.channel;
      if (!chat || !service.threadOf(chat) || !workEnded(store.getState().log, chat, action.requestId, action.text)) return;
      if (!once(`run:${action.requestId}`)) return;
      // Only how it went and a link: what the agent wrote stays in Beluga (the thread is open to the channel).
      void service.report(chat, action.event === 'done' ? 'Done. Open the chat in Beluga to see what changed.' : 'Stopped with an error. Open the chat in Beluga to see why.');
    } else if (action.type === 'approval_add') {
      const chat = action.approval.channel;
      if (!chat || !service.threadOf(chat) || !once(`ok:${action.approval.id}`)) return;
      void service.report(chat, 'Waiting for an approval in Beluga.');
    } else if (action.type === 'question_add') {
      const chat = action.question.channel;
      if (!chat || !service.threadOf(chat) || !once(`q:${action.question.qid}`)) return;
      void service.report(chat, action.question.question.kind === 'plan' ? 'Its plan waits for approval in Beluga.' : 'Waiting for an answer in Beluga.');
    }
  });
}
