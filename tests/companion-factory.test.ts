import { describe, expect, it } from 'vitest';
import { phoneFactories } from '../src/companion/factory-views.js';
import { PhoneFactoryView } from '../src/companion/protocol.js';
import { allNeeds } from '../src/companion/needs-you.js';
import { isToldOf } from '../src/core/sentinel/model.js';
import { Store, initialState } from '../src/core/store.js';
import { factoryNeeds } from '../src/factory/needs.js';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';
import type { FactoryView } from '../src/shared/factory.js';

const NOW = 1_800_000_000_000;

describe('the factory on the phone (BLG-1543)', () => {
  it('shows its members, items and queue by name, read-only where claimed, and fits the protocol', () => {
    const [f] = phoneFactories([demoFactory(NOW)]);
    expect(PhoneFactoryView.parse(f)).toBeTruthy();
    expect(f!.members.map((m) => [m.name, m.online, m.you ?? false])).toEqual([
      ['Ada', true, true],
      ['Theo', true, false],
      ['Mia', false, false],
    ]);
    const addAuth = f!.items.find((i) => i.title === 'add-auth')!;
    expect(addAuth).toMatchObject({ owner: 'Theo', mine: false, access: 'claimed', readOnly: true });
    expect(f!.items.find((i) => i.title === 'webhook-retries')).toMatchObject({ readOnly: false, owner: 'Theo' });
    // Mia let you in to her private one: you see it.
    expect(f!.items.some((i) => i.title === 'pricing-experiment')).toBe(true);
    expect(f!.queue.map((q) => [q.what, q.owner, q.runsWith])).toContainEqual(['Nightly build and tests', 'You', 'qwen3-coder:30b on build-box']);
    // The model selector's groups (BLG-1589): each agent under Mine and the factory's own, then its local models; greyed with why.
    expect(f!.runsWith.map((r) => [r.group, r.why ? 'greyed' : ''])).toEqual([
      ['Claude · Mine', ''],
      ['Claude · build-box’s Claude Max', ''],
      ['Codex · Mine', 'greyed'],
      ['OpenCode · Mine', 'greyed'],
      ['On build-box', ''],
    ]);
    // Names only: no peer id reaches the phone.
    expect(JSON.stringify(f)).not.toContain(DEMO_FACTORY_PEOPLE.theo);
  });

  it('never sends another member’s private item you weren’t let in to', () => {
    const base = demoFactory(NOW);
    const hidden: FactoryView = { ...base, items: base.items.map((i) => (i.title === 'pricing-experiment' ? { ...i, owned: { ...i.owned, letIn: [] } } : i)) };
    const [f] = phoneFactories([hidden]);
    expect(f!.items.some((i) => i.title === 'pricing-experiment')).toBe(false);
  });

  it('names the account each queued run uses: yours by name, another member’s only as theirs (BLG-1647)', () => {
    const base = demoFactory(NOW);
    const f: FactoryView = {
      ...base,
      you: { ...base.you, accounts: [{ agent: 'claude', mine: { label: 'Your Claude', signedIn: true, account: 'a•••@example.com' }, factory: { label: 'The factory’s Claude', signedIn: true, account: 'k•••@example.com' } }] },
      queue: [
        { id: 'q-a', what: 'Mine', owner: DEMO_FACTORY_PEOPLE.you, runsWith: { kind: 'mine', agent: 'claude' }, state: 'queued', position: 1, at: NOW },
        { id: 'q-b', what: 'Theirs', owner: 'someone-else-peer-0000', runsWith: { kind: 'mine', agent: 'claude' }, state: 'queued', position: 2, at: NOW },
        { id: 'q-c', what: 'Factory', owner: DEMO_FACTORY_PEOPLE.you, runsWith: { kind: 'factory', id: 'claude:main' }, state: 'queued', position: 3, at: NOW },
      ],
    };
    const [phone] = phoneFactories([f]);
    expect(phone!.queue.map((q) => q.runsWith)).toEqual(['Your Claude · a•••@example.com', 'Its owner’s Claude', 'The factory’s Claude · k•••@example.com']);
  });

  it('puts knocks, join requests, parked questions, news and health in Needs You with their buttons', () => {
    const base = demoFactory(NOW);
    const f: FactoryView = {
      ...base,
      queue: [...base.queue, { id: 'q-9', what: 'Overnight refactor', owner: DEMO_FACTORY_PEOPLE.you, runsWith: { kind: 'mine', agent: 'claude' }, state: 'waiting', position: 0, at: NOW, why: 'Which database should it use?' }],
      news: [{ id: 'n-1', sentinel: 'factory-sentinel-nightly', title: 'Nightly build passed', body: '312 tests passed.', ok: true, at: NOW }],
      health: { level: 'bad', line: 'Disk 97% full', at: NOW },
    };
    const needs = factoryNeeds([f]);
    const knock = needs.find((n) => n.id.startsWith('factory-knock:'))!;
    expect(knock.title).toBe('Mia knocks on add-auth');
    expect(knock.actions.map((a) => [a.label, a.method, a.args[3]])).toEqual([
      ['Allow', 'factory.knock.answer', true],
      ['Not Now', 'factory.knock.answer', false],
    ]);
    expect(needs.find((n) => n.id.startsWith('factory-join:'))!.actions.map((a) => a.label)).toEqual(['Approve', 'Decline']);
    expect(needs.find((n) => n.id.startsWith('factory-parked:'))).toMatchObject({ title: 'Waits for you: Overnight refactor' });
    expect(needs.find((n) => n.id.startsWith('factory-news:'))).toMatchObject({ kind: 'news', title: 'Nightly build passed' });
    expect(needs.find((n) => n.id.startsWith('factory-health:'))).toMatchObject({ title: 'build-box: Disk 97% full' });
    // A member hears no health notice.
    expect(factoryNeeds([{ ...f, you: { ...f.you, role: 'member' } }]).some((n) => n.id.startsWith('factory-health:'))).toBe(false);
  });

  it('a health notice stays dismissed while its problems do, and shows a new or returned one', () => {
    const store = new Store(initialState('room'));
    const line = (text: string, at: number, level: 'ok' | 'warn' = 'warn'): void => store.dispatch({ type: 'factories', factories: [{ ...demoFactory(NOW), knocks: [], requests: [], health: { level, line: text, at } }] });
    const shown = (): string | undefined => allNeeds(store.getState()).find((n) => n.id.startsWith('factory-health:'))?.id;
    line('Locked · Claude (Main) signed out · 4 ports still open on the office network', 1);
    store.dispatch({ type: 'needs_dismissed', ids: [shown()!] });
    line('Locked · Claude (Main) signed out · 5 ports still open on the office network', 2);
    expect(shown()).toBeUndefined();
    // One cleared: the other stays dismissed. The cleared one back: a card again.
    line('Locked · 5 ports still open on the office network', 3);
    expect(shown()).toBeUndefined();
    line('Locked · Claude (Main) signed out · 5 ports still open on the office network', 4);
    expect(shown()).toBeDefined();
    store.dispatch({ type: 'needs_dismissed', ids: [shown()!] });
    line('Healthy · 80 GB free', 5, 'ok');
    expect(store.getState().dismissedNeeds).toEqual([]);
  });

  it('shows no good run of a sentinel that notifies nobody, its failures, and only the latest good run of others', () => {
    const news = (id: string, sentinel: string, ok = true) => ({ id, sentinel, title: id, body: '', ok, at: NOW });
    const f: FactoryView = { ...demoFactory(NOW), news: [news('q2', 'quiet'), news('l2', 'loud'), news('q1', 'quiet', false), news('l1', 'loud')] };
    const ids = factoryNeeds([f], (n) => n.ok && n.sentinel === 'quiet').filter((n) => n.kind === 'news').map((n) => n.title);
    expect(ids).toEqual(['l2', 'q1']);
    const s = { notify: 'off' as const, steps: [{ kind: 'notify' }] as never };
    expect([isToldOf(s, { state: 'done' }), isToldOf(s, { state: 'done', steps: [{ state: 'done' }] }), isToldOf(s, { state: 'failed' }), isToldOf({ ...s, notify: 'mac' }, { state: 'done' })]).toEqual([false, true, true, true]);
  });
});
