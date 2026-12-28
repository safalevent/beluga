import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TaskRequest } from '../../src/core/gateway/protocol.js';
import { type AgentRef, AgentRequestBody, WsRequestBody } from '../../src/protocol.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { node, task } from './helpers.js';

/** BLG-448: work on someone else's Mac carries and shows the agent that actually runs there: theirs. */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex', model: 'gpt-5-codex' };
const CLAUDE: AgentRef = { runtime: 'claude', label: 'Claude' };

describe('the requester never picks the runtime on a peer’s machine', () => {
  it('drops any agent or runtime a request names, before it reaches the owner', () => {
    const named = { agent: CODEX, runtime: 'codex', model: 'gpt-5' };
    // A room ask may name one too (BLG-520, "@bob:codex"): their Mac still decides (agent-host pickNamed).
    expect(AgentRequestBody.parse({ kind: 'agent_request', requestId: 'r1', prompt: 'hi', channel: 'room', ...named }).agent).toEqual(CODEX);
    expect(AgentRequestBody.parse({ kind: 'agent_request', requestId: 'r1', prompt: 'hi', channel: 'room', ...named })).not.toHaveProperty('runtime');
    expect(AgentRequestBody.parse({ kind: 'agent_request', requestId: 'r1', prompt: 'hi', channel: 'room', ...named })).not.toHaveProperty('model');
    expect(WsRequestBody.parse({ kind: 'ws_request', reqId: 'q1', project: 'landing', task: 'fix it', ...named })).not.toHaveProperty('agent');
    // A gateway ask may name one of the agents their card lists (BLG-503): their Mac still decides (serve.ts agentForAsk).
    const req = TaskRequest.parse({ t: 'task_request', id: 't_aaaaaaaaaaaa', from: 'kay0000000', to: 'bob0000000', kind: 'ask', ask: 'hi', ts: 1, ...named });
    expect(req.agent).toEqual(CODEX);
    expect(req).not.toHaveProperty('runtime');
    expect(req).not.toHaveProperty('model');
  });
});

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

describe("a friend's answer", () => {
  it('runs on the agent of theirs it asked for when it runs there, else on their default and says so (BLG-503)', async () => {
    const kay = await node(net, 'kay2');
    const bob = await node(net, 'bob2', { runs: (a) => a.runtime === 'claude' });
    await befriend(kay.person, bob.person);
    bob.store.dispatch({ type: 'welcome', self: { peerId: bob.id, name: 'bob2', shares: [], agent: true, defaultAgent: CODEX, agents: [CODEX, CLAUDE, { runtime: 'local', label: 'Local model', model: 'ollama/qwen3' }] } });
    bob.trust(kay.id, 'full');
    kay.trust(bob.id, 'trusted');
    const asked = kay.gw.ask({ person: 'bob2', ask: 'look', by: 'agent', agent: CLAUDE });
    await settle(() => task(kay, asked.id)?.state === 'done');
    expect(bob.claude.runs[0]?.place?.agent).toEqual(CLAUDE);
    expect(task(kay, asked.id)?.result?.agent).toEqual(CLAUDE);
    // Their local model isn't running there: their default does it, and the steps say so.
    const local = kay.gw.ask({ person: 'bob2', ask: 'look again', by: 'agent', agent: { runtime: 'local', label: 'Local model' } });
    await settle(() => task(kay, local.id)?.state === 'done');
    expect(bob.claude.runs[1]?.place?.agent).toEqual(CODEX);
    expect(task(kay, local.id)?.result?.agent).toEqual(CODEX);
  }, 30_000);
});
