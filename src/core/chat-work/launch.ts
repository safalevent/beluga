import type { Session } from '../session.js';
import type { Store } from '../store.js';
import { trustOf } from '../trust.js';
import { chatOf } from '../chat/launch.js';
import { ReportBack } from './report-back.js';

/**
 * Start report-back for the daemon (BLG-1172): worktrees started from a chat post back to it, and
 * the person who asked follows them. Reports go into friends' chats (DMs, groups) as your Claude's
 * message, and into the room or Your Mac's chats as your agent's.
 */

const reports = new WeakMap<object, ReportBack>();

/** The session's report-back, while it runs (the board and Your Mac tell it what they start). */
export const reportBackOf = (session: object): ReportBack | undefined => reports.get(session);

export function launchReportBack(host: { readonly session: Session; readonly store: Store }): () => void {
  const { session, store } = host;
  const manager = () => session.workspaces?.manager;
  const friendsChat = () => {
    try {
      return chatOf(session);
    } catch {
      return undefined;
    }
  };
  const report = new ReportBack({
    store,
    selfId: () => session.selfId,
    worktree: (id) => {
      const ws = manager()?.find(id);
      return ws && !ws.archived ? { name: ws.name, ...(ws.askedFrom ? { askedFrom: ws.askedFrom } : {}) } : undefined;
    },
    remember: (id, from) => manager()?.setAskedFrom(id, from),
    post: (chat, text) => {
      if (/^(dm|group):/.test(chat)) friendsChat()?.claude.report(chat, text);
      else session.sendChat(text, true, chat);
    },
    addViewer: (id, peerId) => addViewer(session, id, peerId),
    trustOf: (peerId) => trustOf(store.getState(), peerId),
  });
  reports.set(session, report);
  return () => {
    report.stop();
    reports.delete(session);
  };
}

/**
 * Let someone follow a worktree: in the room, as a member who views it; a friend over the network,
 * through a share of it. Someone who already has it (the whole project shared) keeps what they had;
 * someone who has some of its worktrees gets this one too, at the same level.
 */
function addViewer(session: Session, worktree: string, peerId: string): boolean {
  const state = session.store.getState();
  const ws = session.workspaces?.manager.find(worktree);
  if (!ws) return false;
  if (state.peers.some((p) => p.peerId === peerId && !p.guest)) return session.sharing.invite(worktree, peerId, 'view', { quiet: true });
  const friends = session.sharing.friends;
  if (!friends) return false;
  const grant = friends.grantsOf?.(ws.projectId)[peerId];
  if (grant && !grant.only) return true;
  try {
    friends.shareWithFriend({ peerId, projectId: ws.projectId, workspaceId: worktree, role: grant?.role ?? 'view' });
    return true;
  } catch {
    return false;
  }
}
