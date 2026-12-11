import { describe, expect, it } from 'vitest';
import { MAIN_SUBSCRIPTION, type SubscriptionSettings, addSubscription, chosenSubscription, removeSubscription, renameSubscription, setDefaultSubscription, stateKey, subscriptionsFor } from '../src/shared/subscriptions.js';
import { Settings } from '../src/shared/settings-schema.js';

const two = addSubscription(addSubscription({}, 'claude', 'sub-aaaaaaaa', 'Work'), 'claude', 'sub-bbbbbbbb', 'Client');

describe('subscriptions of one provider', () => {
  it('starts with the sign-in you have, for every provider that can hold more', () => {
    expect(subscriptionsFor({}, 'claude')).toEqual([{ id: MAIN_SUBSCRIPTION, name: 'Main', isDefault: true }]);
    expect(chosenSubscription({}, 'codex').id).toBe(MAIN_SUBSCRIPTION);
    expect(subscriptionsFor({}, 'copilot')).toEqual([]);
  });

  it('keeps the order you added them in, each provider apart', () => {
    expect(subscriptionsFor(two, 'claude').map((s) => s.name)).toEqual(['Main', 'Work', 'Client']);
    expect(subscriptionsFor(two, 'codex')).toHaveLength(1);
  });

  it('a chat uses its own pick, else the default, and says which; a pick that is gone is the default', () => {
    const s = setDefaultSubscription(two, 'claude', 'sub-aaaaaaaa');
    expect(chosenSubscription(s, 'claude')).toEqual({ id: 'sub-aaaaaaaa', from: 'default' });
    expect(chosenSubscription(s, 'claude', { picked: stateKey('claude', 'sub-bbbbbbbb') })).toEqual({ id: 'sub-bbbbbbbb', from: 'chat' });
    expect(chosenSubscription(s, 'claude', { picked: stateKey('claude', MAIN_SUBSCRIPTION) })).toEqual({ id: MAIN_SUBSCRIPTION, from: 'chat' });
    expect(chosenSubscription(removeSubscription(s, 'claude', 'sub-bbbbbbbb'), 'claude', { picked: stateKey('claude', 'sub-bbbbbbbb') })).toEqual({ id: 'sub-aaaaaaaa', from: 'default' });
  });

  it('a pick is one provider’s: the chat on another agent follows that one’s default', () => {
    const s = setDefaultSubscription(addSubscription(two, 'codex', 'sub-cccccccc', 'Work'), 'codex', 'sub-cccccccc');
    expect(chosenSubscription(s, 'codex', { picked: stateKey('claude', MAIN_SUBSCRIPTION) })).toEqual({ id: 'sub-cccccccc', from: 'default' });
  });

  it('removing the default one gives the default back to the first; the first is never removed', () => {
    const s = removeSubscription(setDefaultSubscription(two, 'claude', 'sub-aaaaaaaa'), 'claude', 'sub-aaaaaaaa');
    expect(chosenSubscription(s, 'claude').id).toBe(MAIN_SUBSCRIPTION);
    expect(removeSubscription(two, 'claude', MAIN_SUBSCRIPTION)).toEqual(two);
  });

  it('renames any of them, the first too', () => {
    const s = renameSubscription(renameSubscription(two, 'claude', MAIN_SUBSCRIPTION, ' Personal '), 'claude', 'sub-aaaaaaaa', 'Job');
    expect(subscriptionsFor(s, 'claude').map((x) => x.name)).toEqual(['Personal', 'Job', 'Client']);
  });

  it('survives the settings file, and one written badly costs only itself', () => {
    const saved: SubscriptionSettings = setDefaultSubscription(two, 'claude', 'sub-aaaaaaaa');
    expect(Settings.parse(JSON.parse(JSON.stringify({ subscriptions: saved }))).subscriptions).toEqual(saved);
    // An id is a folder's name: nothing that could lead out of it.
    expect(Settings.parse({ subscriptions: { claude: { extra: [{ id: '../../x', name: 'no' }] } } }).subscriptions).toEqual({ claude: { extra: [] } });
    // The others stay, of this provider and of the next.
    const one = { id: 'sub-aaaaaaaa', name: 'Work' };
    expect(Settings.parse({ subscriptions: { claude: { mainName: 7, default: 'x', extra: [one, { id: 'sub-bbbbbbbb', name: '' }, 3] }, codex: { extra: [one] } } }).subscriptions).toEqual({ claude: { extra: [one] }, codex: { extra: [one] } });
    expect(Settings.parse({ subscriptions: { claude: 'no', codex: { extra: [one] }, other: {} } }).subscriptions).toEqual({ codex: { extra: [one] } });
    expect(Settings.parse({ subscriptionPicks: { 'mac:1': 'claude:sub-aaaaaaaa', 'mac:2': 4, 'mac:3': '../x' } }).subscriptionPicks).toEqual({ 'mac:1': 'claude:sub-aaaaaaaa' });
    expect(Settings.parse({}).subscriptions).toEqual({});
  });
});
