import { runtimeStatuses } from '../agent/runtime/registry.js';
import type { Session } from '../core/session.js';
import type { LogItem } from '../core/store.js';
import { externalRequester } from '../core/trust.js';
import { asksEachStep, confinesEachStep, grantLookup } from './adapters/runs.js';
import { stopAgentWork } from './adapters/stop.js';
import { CLAUDE, sessionControl } from './adapters/session-control.js';
import { sessionFiles } from './adapters/session-files.js';
import { sessionMethods } from './adapters/session-methods.js';
import { isPlasticOnlyTool, withDiscovery } from './adapters/tools/discover.js';
import { fileTools } from './adapters/tools/files.js';
import { peopleTools } from './adapters/tools/people.js';
import { ALL_METHOD_ROWS, methodTools, rowsHere } from './adapters/tools/method-rows.js';
import { sessionReads } from './adapters/session-reads.js';
import { controlTools } from './adapters/tools/control.js';
import { readTools } from './adapters/tools/read.js';
import { stateTools } from './adapters/tools/state.js';
import { peerTools } from './adapters/tools/peers.js';
import { workspaceTools } from './adapters/tools/workspace.js';
import { refusedOnPlastic } from './adapters/tools/plastic.js';
import { sessionState } from './adapters/session-state.js';
import { sessionPeers } from './adapters/session-peers.js';
import { sessionWorkspace } from './adapters/session-workspace.js';
import { REMOTE_FULL_WARNING } from '../shared/remote-full.js';
import { subscribedModels } from '../shared/subscriptions.js';
import { insideTool, looksOnly } from './domain/inside.js';
import { LIMITS } from './domain/limits.js';
import type { ExternalToolDef } from './adapters/mcp-tools.js';
import { DISCOVERY_TOOLS } from './domain/tools.js';
import { attachExternal, detachExternal } from './registry.js';
import { ExternalService } from './service.js';
import { pluginsOf } from '../plugins/registry.js';
import { PluginLine, attachPluginLine, detachPluginLine } from './plugin-line.js';
import type { AskOwner } from './adapters/mcp-tools.js';

/** The external agents' server, in the daemon only. Listens only if you left it on. Returns its stop. */
export function launchExternal(deps: { readonly session: Session; readonly log?: (line: string) => void }): () => Promise<void> {
  const reads = sessionReads({
    state: () => deps.session.store.getState(),
    loadHistory: (id) => deps.session.workspaces?.manager.loadHistory<LogItem>(id) ?? [],
    stepsFor: (channel, itemId) => deps.session.host.stepsFor(channel, itemId),
    runtimes: async () => (await runtimeStatuses()).map((r) => ({ id: r.id, ready: r.state === 'ready', asksEachStep: asksEachStep(r.id), confined: confinesEachStep(r.id), models: (subscribedModels(deps.session.store.getState(), {}, r.id) ?? (r.models.length ? r.models : r.id === CLAUDE ? deps.session.store.getState().models : [])).map((m) => ({ value: m.value, label: m.label })) })),
  });
  const chats = sessionControl(deps.session, { runCap: (id) => LIMITS[service.grants.list().find((g) => g.id === id)?.route ?? (id.startsWith('plugin:') ? 'local' : 'remote')].runs });
  const methods = sessionMethods(deps.session);
  const chatControl = controlTools(reads, chats);
  const workspace = sessionWorkspace(deps.session);
  // A tool named for git is refused on a Plastic project, with the Plastic tool's name (B2-56).
  const others = refusedOnPlastic([...stateTools(sessionState(deps.session), chats), ...workspaceTools(reads, workspace, chats), ...peerTools(sessionPeers(deps.session)), ...methodTools(rowsHere(ALL_METHOD_ROWS), reads, methods, chats.startedBy), ...fileTools(reads, sessionFiles(deps.session), methods), ...peopleTools(methods)], workspace.plastic);
  const shows = (def: ExternalToolDef): boolean => !isPlasticOnlyTool(def.name) || deps.session.store.getState().projects.some((p) => p.plastic);
  const inside = others.filter((def) => insideTool(def.name));
  // A card with no chat waits in the agent's own place, not in the group chat.
  // The agent is the card's peer: its cap on waiting cards applies and a stop finds them. The answer is only for this call, and writes no trust.
  const askCard: AskOwner = (title, detail, once, card, signal) => {
    let full = false;
    return deps.session.host.ask('tool', title, detail, card ? externalRequester(card.agentId) : undefined, card?.chatId ? `ws:${card.chatId}` : card ? externalRequester(card.agentId) : 'room', { once, call: true, ...(card ? { asker: card.agent } : {}), ...(card?.whole ? { whole: true } : {}), ...(signal ? { signal } : {}), onFull: () => (full = true) }).then((answer) => (full ? 'full' : answer));
  };
  const tools = withDiscovery([...readTools(reads, { alsoTools: [...chatControl.map((t) => t.name), ...DISCOVERY_TOOLS], moreTools: others.length }), ...chatControl], others, shows);
  const service = new ExternalService({
    ...(deps.log ? { log: deps.log } : {}),
    tools,
    inside: { all: withDiscovery([], inside, shows), looks: withDiscovery([], inside.filter((def) => looksOnly(def.name)), shows) },
    ask: askCard,
    stopWork: (grantId) => stopAgentWork(deps.session, grantId),
    onMutes: (mutes) => deps.session.store.dispatch({ type: 'agent_mutes', mutes }),
    plugins: () => pluginsOf(deps.session),
    starting: () => !deps.session.store.getState().projectsLoaded,
    notify: (grant) => deps.session.toast(`${grant.name} connected to Beluga as an external agent (${grant.level})`, 'info'),
    notifyRemoteFull: (grant) => {
      const body = `${grant.name} at ${grant.redirectHost} has Full trust from outside this computer. ${REMOTE_FULL_WARNING} Revoke it in Settings › Connections › External agents if you didn't mean this.`;
      deps.session.toast(body, 'error');
      deps.session.notifier.notify({ kind: 'problems', title: `${grant.name} has Full trust from outside this computer`, body });
    },
    notifyLockout: () => {
      const body = 'Too many wrong pairing codes came through a remote address, so new remote sign-ins stop for up to 10 minutes. Connected agents keep working. Wait, or close the route in Settings › Connections › External agents.';
      deps.session.toast(body, 'error');
      deps.session.notifier.notify({ kind: 'problems', title: 'Remote sign-ins are stopped', body });
    },
    notifySuspended: (grant) => {
      deps.session.toast(`${grant.name} was suspended after repeated refusals. Resume or revoke it in Settings › Connections › External agents.`, 'error');
      deps.session.notifier.notify({ kind: 'problems', title: `${grant.name} was suspended`, body: 'It was refused again and again, so Beluga stopped it. Resume or revoke it in Settings › Connections › External agents.' });
    },
  });
  // Your plugins' own line to the same tools: turning one on was the yes (plugin-line.ts).
  const line = new PluginLine({
    plugin: (id) => pluginsOf(deps.session)?.onLine(id),
    tools,
    audit: service.audit,
    ask: askCard,
    stopWork: (grantId) => stopAgentWork(deps.session, grantId),
    starting: () => !deps.session.store.getState().projectsLoaded,
    ...(deps.log ? { log: deps.log } : {}),
  });
  attachPluginLine(deps.session, line);
  const outside = grantLookup(service.grants, Date.now, () => service.status().paused === true);
  deps.session.host.setExternalAgents((requester) => line.lookup(requester) ?? outside(requester));
  attachExternal(deps.session, service);
  const starting = service.start();
  return async () => {
    await starting;
    detachExternal(deps.session);
    detachPluginLine(deps.session);
    await line.stop();
    await service.stop();
  };
}
