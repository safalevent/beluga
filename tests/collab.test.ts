import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Session, type RoomControl, type SessionOptions as SessionOpts } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState, type DomainState } from '../src/core/store.js';
import { createDemoWorkspaces } from '../src/demo.js';
import { deriveKeys, generateIdentity, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import type { WorkspaceManager } from '../src/workspaces/manager.js';
import { waitFor } from './helpers.js';

const secret = generateSecret();
const keys = deriveKeys(secret);
const HOST = generateIdentity();
let hub: Hub;
const sessions: Session[] = [];
/**
 * The demo projects take ~100 git commands to build (about a second alone, several under a busy
 * parallel run), so the tests share one set, built once. Each test has its own fresh room and
 * peers, and the workspaces it talks in don't depend on what another test said there.
 */
let demo: WorkspaceManager;
// Two real repos with history and worktrees: well past 30 s on a busy Windows runner.
beforeAll(async () => {
  demo = await createDemoWorkspaces();
}, 120_000);

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  await hub?.close();
});

type Script = (input: AgentRunInput) => Promise<string>;

function peer(name: string, opts: { script?: Script; workspaces?: WorkspaceManager; host?: boolean; approvalTimeoutMs?: number; findConversation?: SessionOpts['findConversation'] } = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), `klaud-${name}-`)));
  const shares = new ShareService([{ name: 'proj', root, writable: false }]);
  const store = new Store(initialState('test', 'ask'));
  const client = new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name, shares: shares.infos, agent: true }, reconnect: false, ...(opts.host ? { identity: HOST } : {}) });
  const runs: AgentRunInput[] = [];
  const room: RoomControl | undefined = opts.host
    ? {
        removePerson: (id) => {
          hub.kick(id);
          const fresh = generateSecret();
          hub.replaceInvite(fresh, deriveKeys(fresh));
        },
        newInvite: () => undefined,
        setOpen: (open) => hub.setOpen(open),
        clearHistory: () => hub.clearHistory(),
      }
    : undefined;
  const session = new Session({
    client,
    store,
    shares,
    agentCwd: root,
    requestTimeoutMs: 2000,
    agentTimeoutMs: 4000,
    approvalTimeoutMs: opts.approvalTimeoutMs,
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    ...(opts.workspaces ? { workspaces: opts.workspaces } : {}),
    ...(opts.findConversation ? { findConversation: opts.findConversation } : {}),
    ...(room ? { room } : {}),
    createAgent: (): AgentBackend => ({
      run: async (input) => {
        runs.push(input);
        return opts.script ? opts.script(input) : `echo: ${input.prompt}`;
      },
    }),
  });
  session.start();
  sessions.push(session);
  return { session, state: store.getState, runs };
}

type P = ReturnType<typeof peer>;
const agentDone = (s: DomainState, text?: string) => s.log.some((l) => l.type === 'agent' && l.status === 'done' && (!text || l.text.includes(text)));
async function room(...peers: P[]): Promise<void> {
  await waitFor(() => peers.every((p) => p.state().peers.length === peers.length && p.state().self));
}

describe("Claude's questions and plans", () => {
  it("routes a friend's Claude's question to you, the one who asked, and only accepts your answer", async () => {
    hub = await startHub({ keys });
    const bob = peer('bob', {
      script: async (input) => {
        const a = await input.askUser!({ kind: 'plan', plan: '1. do it' });
        return a.kind === 'plan' && a.approve ? 'approved and done' : `not approved: ${a.kind === 'plan' ? a.feedback : a.kind}`;
      },
    });
    const kay = peer('kay');
    await room(bob, kay);
    bob.session.store.dispatch({ type: 'trust', peerId: kay.session.selfId, trusted: true });
    kay.session.submit('@claude:bob plan the auth work');
    const q = await waitFor(() => kay.state().questions[0]);
    expect(q.question.kind).toBe('plan');
    expect(bob.state().questions).toHaveLength(0); // it's kay's to answer, not bob's
    kay.session.questions.answer(q.qid, { kind: 'plan', approve: true, feedback: '' });
    await waitFor(() => agentDone(kay.state(), 'approved and done'));
  });
});

describe('sharing a workspace', () => {

  it("nobody else's agent writes into a worktree, nor a guest's agent for someone else's ask", async () => {
    hub = await startHub({ keys });
    const mgr = demo;
    const kay = peer('kay', { workspaces: mgr });
    const bob = peer('bob');
    const cat = peer('cat');
    await room(kay, bob, cat);
    await kay.session.workspaces!.refresh();
    const ws = mgr.list.flatMap((p) => p.workspaces).find((w) => w.name === 'add-auth')!;
    const channel = `ws:${ws.id}`;
    kay.session.sharing.invite(ws.id, bob.session.selfId, 'contribute');
    await waitFor(() => bob.state().shared[0]);
    const forged = (from: P, requester: string) => from.session.send({ kind: 'agent_event', requestId: `f-${requester}`, requester, event: 'done', text: 'forged', channel }, { to: kay.session.selfId });
    forged(cat, cat.session.selfId); // not invited
    forged(bob, kay.session.selfId); // invited, but not their own ask
    await new Promise((r) => setTimeout(r, 200));
    expect(kay.state().log.some((l) => l.type === 'agent' && l.text === 'forged')).toBe(false);
  });
});

describe('sharing a folder with one person', () => {
  it('only that person sees and can open it, and it goes away when you stop', async () => {
    hub = await startHub({ keys });
    const kay = peer('kay');
    const bob = peer('bob');
    const eve = peer('eve');
    await room(kay, bob, eve);
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-notes-')));
    (await import('node:fs')).writeFileSync(path.join(dir, 'plan.md'), '# plan');
    kay.session.shareFolder(dir, false, [bob.session.selfId]);
    const offer = await waitFor(() => bob.state().offers[0]);
    expect(eve.state().offers).toHaveLength(0);
    expect(bob.state().browser.rows.some((r) => r.label.includes('(shared with you)'))).toBe(true);
    const files = await bob.session.listFiles({ owner: kay.session.selfId, share: offer.name, path: '' });
    expect(files.map((f) => f.name)).toEqual(['plan.md']);
    await expect(eve.session.listFiles({ owner: kay.session.selfId, share: offer.name, path: '' })).rejects.toThrow();
    kay.session.unshareFolder(offer.name);
    await waitFor(() => bob.state().offers.length === 0);
  });
});

describe('the host manages the room', () => {
  it('removes a person; they are told and can not come back with the old link', async () => {
    hub = await startHub({ keys, hostId: HOST.peerId });
    const kay = peer('kay', { host: true });
    const bob = peer('bob');
    await room(kay, bob);
    expect(kay.session.isHost).toBe(true);
    expect(bob.session.isHost).toBe(false);
    kay.session.removePerson(bob.session.selfId);
    await waitFor(() => kay.state().peers.length === 1);
    await waitFor(() => bob.state().log.some((l) => l.type === 'system' && l.text.includes('removed')));
  });

  it('clears the group chat for everyone; others can only clear their own screen', async () => {
    hub = await startHub({ keys, hostId: HOST.peerId });
    const kay = peer('kay', { host: true });
    const bob = peer('bob');
    await room(kay, bob);
    kay.session.submit('hello');
    await waitFor(() => bob.state().log.some((l) => l.type === 'chat'));
    bob.session.clearChat('room', { everyone: true }); // not the host: only bob's screen
    await new Promise((r) => setTimeout(r, 100));
    expect(kay.state().log.some((l) => l.type === 'chat')).toBe(true);
    kay.session.clearChat('room', { everyone: true });
    await waitFor(() => !bob.state().log.some((l) => l.type === 'chat') && !kay.state().log.some((l) => l.type === 'chat'));
  });

  it('closes the room to newcomers', async () => {
    hub = await startHub({ keys, hostId: HOST.peerId });
    const kay = peer('kay', { host: true });
    await room(kay);
    kay.session.setRoomOpen(false);
    expect(kay.state().roomOpen).toBe(false);
    const late = peer('late');
    await waitFor(() => late.state().log.some((l) => l.type === 'system' && /isn't taking new people/.test(l.text)));
  });
});

describe('Claude Code agent worktrees', () => {
  it('removes the finished ones and keeps those with uncommitted work', async () => {
    const mgr = demo; // the only test that removes worktrees; no other test looks at agent worktrees
    const api = mgr.list.find((p) => p.name === 'bob-api')!;
    const agents = api.workspaces.filter((w) => /[\\/]\.claude[\\/]worktrees[\\/]/.test(w.path));
    expect(agents).toHaveLength(2);
    (await import('node:fs')).writeFileSync(path.join(agents[0]!.path, 'wip.txt'), 'not committed');
    await mgr.refresh();
    const res = await mgr.cleanAgentWorktrees(api.id);
    expect(res).toEqual({ removed: [agents[1]!.id], kept: 1 });
    const left = mgr.list.find((p) => p.id === api.id)!.workspaces.filter((w) => /[\\/]\.claude[\\/]worktrees[\\/]/.test(w.path));
    expect(left.map((w) => w.id)).toEqual([agents[0]!.id]);
  });
});

