import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHome } from '../home.js';
import type { Session } from '../session.js';
import type { LogItem, Store } from '../store.js';
import type { WorktreeEvent } from '../workspace-controller.js';
import { factoryExtensionOf, memberPolicyOf, onFactoryChanged } from '../../factory/host.js';
import { currentAsker } from '../client-context.js';
import { NO_SORTING } from '../../shared/sorting.js';
import { type MemberSorting, TriageService } from './service.js';

/** Which triage service serves a session (the daemon's), so the API can reach it. */
const services = new WeakMap<object, TriageService>();

export interface TriageHost {
  readonly session: Session;
  readonly store: Store;
  readonly demo: boolean;
  /** This Beluga is a factory: each member's chats follow that member's own settings (service.ts members). */
  readonly factory?: boolean;
}

/** Start each chat's category and Remind Me Later for the daemon: ~/.beluga/triage.json; the demo's lives in a temporary folder. */
export function launchTriage(host: TriageHost): () => void {
  const { session, store } = host;
  const dir = host.demo ? mkdtempSync(path.join(os.tmpdir(), 'beluga-demo-triage-')) : belugaHome();
  const service = new TriageService({
    store,
    file: path.join(dir, 'triage.json'),
    ...(host.factory ? { members: membersOf(session) } : {}),
    notify: (e) => session.notifier.notify(e),
    notifyMember: (peer, e) => session.notifier.notifyMember(peer, e),
    history: (id) => session.workspaces?.manager.loadHistory<LogItem>(id) ?? [],
    ...(session.workspaces ? { onWorktree: (listener: (event: WorktreeEvent) => void) => session.workspaces!.onWorktree(listener), forgetReminders: (ids: readonly string[]) => session.workspaces!.forgetReminders(ids), archive: (id: string) => session.workspaces!.archive(id, false, { quiet: true, auto: true }) } : {}),
  });
  services.set(session, service);
  // An access, a knock answered or a member gone changes who sorts which chat.
  const offChanged = host.factory ? onFactoryChanged(session, () => service.syncGuests()) : undefined;
  return () => {
    offChanged?.();
    services.delete(session);
    service.stop();
    if (host.demo) rmSync(dir, { recursive: true, force: true });
  };
}

/** Whose each chat is, and how they sort (the factory's own policy; until it's there, nothing happens by itself). */
const membersOf = (session: Session): MemberSorting => ({
  ownerOf: (channel) => memberPolicyOf(session)?.sorter?.(channel.slice(3))?.peer,
  sortingOf: (channel) => memberPolicyOf(session)?.sorter?.(channel.slice(3))?.sorting ?? NO_SORTING,
  guests: {
    people: () => memberPolicyOf(session)?.people?.() ?? new Map(),
    sees: (peer, id) => !memberPolicyOf(session)?.hidden(peer).has(id),
    sortingFor: (peer) => memberPolicyOf(session)?.sortingFor?.(peer) ?? NO_SORTING,
    asker: () => {
      const by = currentAsker();
      return by?.kind === 'member' ? by.id : undefined;
    },
    turnOf: (channel) => factoryExtensionOf(session)?.turnOf?.(channel) || undefined,
  },
});

/** The session's triage service, or a clear error where there is none (the terminal on its own). */
export function needTriage(session: object): TriageService {
  const service = services.get(session);
  if (!service) throw new Error('Chat categories need the Beluga app (its daemon): they are not available here.');
  return service;
}

/** Runs `send`, a prompt Beluga sends in your name by itself, so the session's triage doesn't take it for your message. */
export function sendAutomatic<T>(session: object, send: () => T): T {
  const service = services.get(session);
  return service ? service.automatic(send) : send();
}
