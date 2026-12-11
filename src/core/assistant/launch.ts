import { mkdtempSync } from 'node:fs';
import { reportBackOf } from '../chat-work/launch.js';
import os from 'node:os';
import path from 'node:path';
import { pretendSystem } from '../gateway/demo-system.js';
import { belugaHome } from '../home.js';
import { boardOf } from '../board/registry.js';
import { plansOf } from '../plans/registry.js';
import type { Session } from '../session.js';
import type { Store } from '../store.js';
import { MacAssistant } from './assistant.js';
import { attachAssistant, detachAssistant } from './registry.js';

/**
 * Start "Your Mac" for the daemon (the Mac app's Beluga): its folder in ~/.beluga/assistant, its
 * history loaded. The demo's lives in a temporary folder and looks at a pretend Mac.
 */
export function launchAssistant(host: { readonly session: Session; readonly store: Store; readonly demo: boolean }): () => void {
  const { session, store } = host;
  const dir = host.demo ? mkdtempSync(path.join(os.tmpdir(), 'beluga-demo-assistant-')) : path.join(belugaHome(), 'assistant');
  const assistant = new MacAssistant({
    store,
    dir,
    selfId: () => session.selfId,
    ...(host.demo ? { system: pretendSystem() } : {}),
    // Started from a chat: the worktree reports back there (BLG-1172).
    startWorktree: async (projectId, message, { chat, ...opts }) => {
      const ws = await session.workspaces?.startWorktree(projectId, message, (p, rule, project) => session.nameTask(p, rule, project), { ...opts, quiet: true });
      if (ws && chat) reportBackOf(session)?.started(ws.id, { chat });
      return ws;
    },
    startTask: async (key, chat) => {
      const board = boardOf(session);
      if (!board) throw new Error('Tasks need the Beluga app');
      const wsId = await board.start(key, { claude: true, quiet: true });
      if (chat) reportBackOf(session)?.started(wsId, { chat, key: board.board.need(key).key });
      return wsId;
    },
    startPlan: async (projectId, goal) => {
      const plans = plansOf(session);
      if (!plans) throw new Error('Plans need the Beluga app');
      return plans.create({ projectId, goal }, { quiet: true });
    },
    archiveWorktree: async (id) => {
      if (!session.workspaces) throw new Error('Archiving needs the Beluga app');
      return session.workspaces.archive(id);
    },
  });
  attachAssistant(session, assistant);
  return () => {
    detachAssistant(session);
    assistant.stop();
  };
}
