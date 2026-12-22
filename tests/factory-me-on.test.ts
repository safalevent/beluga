import { describe, expect, it } from 'vitest';
import { isMineOn, meOn, type FactoryView } from '../src/shared/factory.js';
import { phoneFactories } from '../src/companion/factory-views.js';
import { factoryNeeds } from '../src/factory/needs.js';
import { queueRows } from '../src/agent/factory-tools.js';
import { factorySource } from '../packages/mac/src/factory/sidebar/sidebar-model.js';

/**
 * Who you are on a factory (BLG-1636): every Mine and owner check reads the factory's own id for you
 * (`you.peerId`), never this Mac's network id. Here the two differ, and your items stay yours.
 */

const YOU_THERE = 'you-on-the-factory-0';
const MAC_ID = 'this-macs-network-id';
const MIA = 'mia0000000000000';

const view = (peerId: string | undefined): FactoryView =>
  ({
    id: 'f'.repeat(64),
    name: 'lucebox',
    kind: 'Linux',
    icon: 'server',
    online: true,
    version: '1',
    you: { ...(peerId ? { peerId } : {}), role: 'member', signIns: [] },
    members: [
      { peerId: YOU_THERE, name: 'Kayra', role: 'member', online: true, running: 0, queued: 0 },
      { peerId: MIA, name: 'Mia', role: 'admin', online: true, running: 0, queued: 0 },
      { peerId: MAC_ID, name: 'Not you', role: 'member', online: false, running: 0, queued: 0 },
    ],
    items: [
      { item: { kind: 'chat', id: 'c-mine' }, title: 'Mine', owned: { owner: YOU_THERE, access: 'private', letIn: [] }, running: false },
      { item: { kind: 'chat', id: 'c-mia' }, title: 'Mia’s', owned: { owner: MIA, access: 'open', letIn: [] }, running: false },
    ],
    requests: [],
    knocks: [],
    runners: [],
    queue: [
      { id: 'ws:q-mine', what: 'Mine waits', owner: YOU_THERE, state: 'waiting', position: 0, at: 1, runsWith: { kind: 'mine', agent: 'claude' } },
      { id: 'ws:q-mia', what: 'Mia’s waits', owner: MIA, state: 'waiting', position: 1, at: 1, runsWith: { kind: 'mine', agent: 'claude' } },
    ],
    limits: { running: 4, perMember: 2 },
    load: 0,
    slack: { connected: false },
  }) as unknown as FactoryView;

describe('who you are on a factory', () => {
  const f = view(YOU_THERE);

  it('is the factory’s own id for you, not this Mac’s', () => {
    expect(meOn(f)).toBe(YOU_THERE);
    expect(isMineOn(f, YOU_THERE)).toBe(true);
    expect(isMineOn(f, MAC_ID)).toBe(false);
  });

  it('marks your items as yours on the phone, in Waiting for you, for the agent and in the sidebar', () => {
    const [phone] = phoneFactories([f]);
    expect(phone!.items.filter((i) => i.mine).map((i) => i.id)).toEqual(['c-mine']);
    expect(phone!.members.find((m) => m.you)?.name).toBe('Kayra');

    expect(factoryNeeds([f]).filter((n) => n.id.startsWith('factory-parked:')).map((n) => n.title)).toEqual(['Waits for you: Mine waits']);

    const [rows] = queueRows([f], { mine: true, now: 2 }) as { items: { item: string }[] }[];
    expect(rows!.items.map((r) => r.item)).toEqual(['q-mine']);

    const src = { machine: { id: 'box', name: 'lucebox' }, snapshot: undefined } as unknown as Parameters<typeof factorySource>[0];
    const { marks } = factorySource(src, f, meOn(f));
    expect(marks.get('c-mine')?.person).toBe('me');
    expect(marks.get('c-mia')?.person).toBe(MIA);
  });

  it('marks nothing as yours when an older factory leaves your id out', () => {
    const old = view(undefined);
    expect(meOn(old)).toBeUndefined();
    expect(isMineOn(old, YOU_THERE)).toBe(false);
    expect(phoneFactories([old])[0]!.items.some((i) => i.mine)).toBe(false);
  });
});
