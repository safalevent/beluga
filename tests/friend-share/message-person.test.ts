import { afterEach, describe, expect, it } from 'vitest';
import { createGatewayToolDefs } from '../../src/agent/gateway-tools.js';
import { decideTool } from '../../src/agent/policy.js';
import type { RoomBridge } from '../../src/agent/types.js';
import { gatewayBridge } from '../../src/core/agent-bridge.js';
import { agentMessage, findFriend } from '../../src/core/agent-message.js';
import { type NetworkService, attachNetwork } from '../../src/core/network.js';
import { humanizeTool } from '../../src/shared/step-titles.js';
import { type Crowd, SLOW, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Mac, mac } from './helpers.js';

/** "Message @bran about…": your Claude sends Bran a direct message, not a line in a room Bran isn't in. */

let net: Crowd | undefined;
const macs: Mac[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
});

type Handler = (a: unknown, e: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;

describe('message_person', () => {
  it('finds a friend by name, "@handle" or peer id', () => {
    const friends = [
      { peerId: 'p1', name: 'Bran' },
      { peerId: 'p2', name: 'Ata Demir' },
    ];
    expect(findFriend('bran', friends)?.peerId).toBe('p1');
    expect(findFriend('@Bran', friends)?.peerId).toBe('p1');
    expect(findFriend('@atademir', friends)?.peerId).toBe('p2');
    expect(findFriend('p2', friends)?.peerId).toBe('p2');
    expect(findFriend('mia', friends)).toBeUndefined();
  });

  it('says who wrote it', () => {
    expect(agentMessage('kay', '  The fix is on a branch.  ')).toBe("kay's Claude, for kay:\n\nThe fix is on a branch.");
  });

  it('runs in your own run, and asks in anyone else’s', () => {
    const ctx = { cwd: '/w', roots: ['/w'], autoEdit: false, scope: 'folder' } as const;
    expect(decideTool('mcp__beluga__message_person', { person: 'bran', text: 'hi' }, { ...ctx, yourRun: true })).toBe('allow');
    expect(decideTool('mcp__beluga__message_person', { person: 'bran', text: 'hi' }, ctx)).toBe('ask');
  });

  it('shows as a step in words', () => {
    expect(humanizeTool('mcp__beluga__message_person', { person: 'bran', text: 'hi' })).toMatchObject({ done: 'Messaged bran', doing: 'Messaging bran', person: 'bran' });
  });

  it('sends a friend a direct message from you, and says so in the conversation', async () => {
    net = await crowd();
    const kay = await mac(net, 'kay');
    const bran = await mac(net, 'bran');
    macs.push(kay, bran);
    await befriend(kay.person, bran.person);
    attachNetwork(kay.session, { mesh: kay.person.mesh } as unknown as NetworkService);
    await settle(() => kay.store.getState().network.friends.some((f) => f.peerId === bran.id));
    const defs = createGatewayToolDefs({ gateway: gatewayBridge(kay.session, 'ws:abc') } as unknown as RoomBridge);
    const send = defs.find((d) => d.name === 'message_person')!.handler as Handler;

    const res = await send({ person: '@bran', text: 'The timeouts are fixed on a branch.' }, {});
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('Sent to bran');
    await settle(() => bran.person.mesh.dmHistory(kay.id).some((m) => m.text.includes('The timeouts are fixed')));
    expect(bran.person.mesh.dmHistory(kay.id).at(-1)!.text).toBe("kay's Claude, for kay:\n\nThe timeouts are fixed on a branch.");
    expect(kay.store.getState().log.some((l) => l.type === 'system' && l.channel === 'ws:abc' && l.text === 'Sent bran a direct message.')).toBe(true);

    const nobody = await send({ person: 'mia', text: 'hi' }, {});
    expect(nobody.isError).toBe(true);
    expect(nobody.content[0]!.text).toContain('No friend called "mia"');
  }, 60_000 * SLOW);
});
