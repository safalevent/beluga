import { assistantOf } from '../assistant/registry.js';
import { sentinelOf } from '../sentinel/registry.js';
import type { Session } from '../session.js';
import path from 'node:path';
import { belugaHome } from '../home.js';
import { dropHanded, handBetween } from '../handed-files.js';
import { carryThreadWork } from '../../workspaces/thread-carry.js';
import { ThreadService } from './service.js';
import { taskPlaces } from '../../machines/task-places.js';

/** Which service serves a session (the daemon's), so its runs reach the thread tools. */
const all = new WeakMap<object, ThreadService>();

export const threadsOf = (session: object): ThreadService | undefined => all.get(session);

/**
 * A person's Stop in a chat, from the Mac or the phone: the threads under it stop too. A steer, the
 * watchdog and Your Mac stop a run on the host, and the children go on. An archive or a delete takes
 * the threads along by its own rule (family.ts).
 */
export function stopChat(session: Session, channel: string): ReturnType<Session['host']['stopRun']> {
  const threads = threadsOf(session)?.stopTree(channel) ?? 0;
  return session.host.stopRun(channel, { threads });
}

/** A person's Stop All Running on a chat: the threads under it stop, as with stopChat, and its own turn goes on. */
export function stopThreadsUnder(session: Session, id: string): { readonly stopped: number } {
  const stopped = threadsOf(session)?.stopUnder(`ws:${id}`) ?? 0;
  if (stopped) session.toast(`Stopped ${stopped} thread${stopped === 1 ? '' : 's'}`, 'success');
  else session.toast('No thread is running here');
  return { stopped };
}

/** Start child threads for the daemon (core/threads). Its runs get the tools only with prefs.agentThreads on. */
export function launchThreads(session: Session, opts: { readonly wakeMs?: number } = {}): () => void {
  const controller = session.workspaces;
  if (!controller) return () => undefined;
  const manager = controller.manager;
  const service = new ThreadService({
    store: session.store,
    selfId: () => session.selfId,
    projects: () => manager.list,
    find: (id) => manager.find(id),
    setThread: (id, thread) => controller.setThread(id, thread),
    // A thread comes with no When done pick: the project's default (shared/when-done.ts).
    newWorktree: (projectId, name, o) => controller.newWorktree(projectId, name, { quiet: true, ...(controller.landsByDefault(projectId) ? { land: true } : {}), ...o }),
    newChat: (projectId, title, o) => controller.newChat(projectId, title, undefined, { quiet: true, ...o }),
    setAgent: (id, agent) => manager.setAgent(id, agent),
    followPick: (id, parent) => session.subscriptions.followPick(`ws:${id}`, parent),
    setEffort: (id, effort) => manager.setEffort(id, effort),
    ask: (prompt, channel, requestId, o) => {
      session.host.noteActs(requestId, o.member);
      controller.ensureLoaded(channel.slice(3));
      // Shown as an agent's message. The run stays viaAgent false: that flag means a friend's agent, and Codex then gives it a friend's sandbox.
      session.sendChat(o.shown, true, channel, requestId, o.urgent && session.host.runningIn(channel));
      // Into its lane at once (not on the next turn, as requestAgent is), so a Stop on its queued row always finds it.
      if (o.urgent) session.requestAgent(session.selfId, prompt, false, channel, true, undefined, requestId);
      else session.host.runFor(session.selfId, channel, prompt, session.store.getState().planMode[channel] === true, requestId);
    },
    handed: (text, from, to, asks) => handBetween(manager.list, text, from, to, asks),
    stopRun: (channel) => void session.host.stopRun(channel, { quiet: true }),
    runsAgent: (agent) => session.runsAgent(agent),
    canSteer: (runtime) => session.canSteer(runtime),
    wake: (channel, prompt, line, requestId, member) => {
      session.host.noteActs(requestId, member);
      session.store.dispatch({ type: 'system', text: line, channel });
      session.host.runFor(session.selfId, channel, prompt, session.store.getState().planMode[channel] === true, requestId);
    },
    markSentinel: (id) => controller.markSentinel(id),
    actedFor: (requestId) => session.host.actedFor(requestId),
    leaving: (id) => controller.isLeaving(id),
    goWith: (child, parent) => controller.goWith(child, parent),
    // The app's own Archive, Delete and Restore: the threads under it go and come back with it (family.ts).
    archive: async (id, caller) => (await controller.askEndSummary(id, 'archive', caller), controller.archive(id)),
    remove: async (id, told, caller) => (await controller.askEndSummary(id, 'delete', caller), controller.remove(id, { told })),
    deleteLoss: (id) => controller.deleteLoss(id),
    restore: (id) => controller.restoreForMessage(id),
    // A finished thread's commits go back to its parent's branch (BLG-1614); a merge shows in the parent's status at once.
    carry: async (child, parent, busy, hold) => {
      const project = (root: string) => manager.list.find((p) => p.root === root);
      const side = (w: NonNullable<typeof parent>) => ({ path: w.path, projectRoot: w.projectRoot, projectName: project(w.projectRoot)?.name ?? w.projectRoot, ...(w.branch ? { branch: w.branch } : {}) });
      const work = await carryThreadWork({ child: { ...side(child), name: child.name }, ...(parent ? { parent: side(parent) } : {}), base: project(child.projectRoot)?.base ?? 'HEAD', busy, ...(hold ? { hold } : {}) });
      if (work?.back.kind === 'merged' && work.commits > 0) void controller.refresh().catch(() => undefined);
      return work;
    },
    terminalDriving: (channel) => session.agentTerms?.driving(channel) ?? false,
    sentinelChat: (channel) => sentinelOf(session)?.threadParent(channel),
    sentinelStarts: (channel) => sentinelOf(session)?.startsWith(channel),
    hasMacChat: (channel) => Boolean(assistantOf(session)?.chats().chats.some((c) => c.channel === channel)),
    ...(opts.wakeMs !== undefined ? { wakeMs: opts.wakeMs } : {}),
    // A thread on one of your computers or a factory (BLG-1667): the board's place path.
    places: taskPlaces(session),
    awayFile: path.join(belugaHome(), 'away-threads.json'),
  });
  all.set(session, service);
  // What a restart left: reports still on their way, and turns that no run finishes now.
  void controller.refresh().then(() => service.recover()).catch(() => undefined);
  // What other chats handed a chat goes when it is deleted.
  const offRemoved = controller.onWorktree?.((e) => {
    if (e.kind === 'removed') dropHanded(belugaHome(), `ws:${e.id}`);
  });
  return () => {
    offRemoved?.();
    all.delete(session);
    service.stop();
  };
}
