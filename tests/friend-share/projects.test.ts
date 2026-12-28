import { afterEach, describe, expect, it } from 'vitest';
import { cannotTake } from '../../src/net/mesh/features.js';
import { createDemoWorkspaces } from '../../src/demo.js';
import { type Crowd, SLOW, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Mac, mac } from './helpers.js';

/** BLG-204: a project shared with a friend over the network (nobody hosts): two simulated Macs on a local testnet. */

let net: Crowd | undefined;
const macs: Mac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});
const chatSeen = (m: Mac, channel: string, text: string) => m.store.getState().log.some((l) => l.type === 'chat' && l.channel === channel && l.text === text);

describe('sharing a project with a friend over the network', () => {

  it('a friend who can only follow along can read but not ask', async () => {
    net = await crowd();
    const ata = await mac(net, 'ata', { workspaces: await createDemoWorkspaces() });
    const kay = await mac(net, 'kay');
    macs.push(ata, kay);
    await befriend(ata.person, kay.person);
    const project = ata.store.getState().projects.find((p) => p.name === 'bob-api')!;
    const ws = project.workspaces.find((w) => !w.archived && !w.external && w.kind !== 'main')!;
    ata.session.sharing.shareWithFriend({ peerId: kay.id, workspaceId: ws.id, role: 'view' });
    const shared = await settle(() => kay.store.getState().sharedProjects[0]);
    expect(shared.worktrees.map((w) => w.id)).toEqual([ws.id]);
    expect(shared.role).toBe('view');
    // The composer refuses (a toast says why); nothing reaches ata's Claude.
    expect(kay.session.submit('do something', { channel: `ws:${ws.id}` })).toBe(false);
    ata.session.sendChat('watch this', false, `ws:${ws.id}`);
    await settle(() => chatSeen(kay, `ws:${ws.id}`, 'watch this'));
    expect(ata.runs).toHaveLength(0);
  }, 40_000 * SLOW);

  it('only friends, and a friend whose Beluga is too old is told at once', async () => {
    net = await crowd();
    const ata = await mac(net, 'ata');
    macs.push(ata);
    // Reject a non-friend before resolving the project; no repositories need to be created.
    expect(() => ata.session.sharing.shareWithFriend({ peerId: 'x'.repeat(32), projectId: 'not-shared', role: 'view' })).toThrow(/friend first/);
    expect(cannotTake('Ata', { version: '0.6.0+mac.1.1.0', can: ['chat.files', 'task.ask'] }, 'share.project')).toBeDefined();
    expect(cannotTake('Ata', { version: '0.6.3+mac.1.3.0', can: ['share.project'] }, 'share.project')).toBeUndefined();
  }, 20_000 * SLOW);
});
