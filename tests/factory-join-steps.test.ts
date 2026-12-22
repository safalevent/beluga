import { describe, expect, it } from 'vitest';
import type { FactoryView } from '../src/shared/factory.js';
import { usableThere, waitingFor } from '../src/shared/factory-join.js';

const f = (over: Partial<Pick<FactoryView, 'runners' | 'you'>>): Pick<FactoryView, 'name' | 'runners' | 'you'> => ({
  name: 'Lucebox',
  runners: [],
  you: { role: 'member', signIns: [] } as unknown as FactoryView['you'],
  ...over,
});

describe('the member’s join, after Join', () => {
  it('knows an answer that waits for an admin, and its factory', () => {
    expect(waitingFor('You asked to join Lucebox. An admin there lets you in; then join again with the same link.')).toEqual({ name: 'Lucebox' });
    expect(waitingFor('That code doesn’t open a factory.')).toBeUndefined();
  });

  it('says what you can use there and which account runs your work', () => {
    const own = usableThere(
      f({
        runners: [
          { id: 'a', kind: 'subscription', agent: 'claude', label: 'Claude Max', signedIn: true },
          { id: 'b', kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3:32b', label: 'Ollama' },
          { id: 'github', kind: 'github', label: 'GitHub' },
        ],
      }),
    );
    expect(own.models).toEqual(['Claude, on Claude Max', 'qwen3:32b, a local model']);
    expect(own.account).toContain('Lucebox’s own account');
    expect(own.ready).toBe(true);

    const mine = usableThere(f({ you: { role: 'member', signIns: ['claude'] } as unknown as FactoryView['you'] }));
    expect(mine.account).toContain('your own sign-in there (Claude)');

    const none = usableThere(f({}));
    expect(none.ready).toBe(false);
    expect(none.account).toContain('Sign in below');
  });
});

describe('the phone’s Join a Factory', () => {
  it('gets only what its screen shows of the factory it joined', async () => {
    const { phoneJoined } = await import('../src/shared/factory-join.js');
    const joined = phoneJoined({ id: 'f'.repeat(64), online: true, ...f({ runners: [{ id: 'b', kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3:32b', label: 'Ollama' }] }) } as never);
    expect(Object.keys(joined).sort()).toEqual(['account', 'id', 'models', 'name', 'online', 'ready']);
    expect(joined.models).toEqual(['qwen3:32b, a local model']);
  });
});
