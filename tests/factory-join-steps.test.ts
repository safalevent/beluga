import { describe, expect, it } from 'vitest';
import type { FactoryView } from '../src/shared/factory.js';

const f = (over: Partial<Pick<FactoryView, 'runners' | 'you'>>): Pick<FactoryView, 'name' | 'runners' | 'you'> => ({
  name: 'Lucebox',
  runners: [],
  you: { role: 'member', signIns: [] } as unknown as FactoryView['you'],
  ...over,
});

describe('the phone’s Join a Factory', () => {
  it('gets only what its screen shows of the factory it joined', async () => {
    const { phoneJoined } = await import('../src/shared/factory-join.js');
    const joined = phoneJoined({ id: 'f'.repeat(64), online: true, ...f({ runners: [{ id: 'b', kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3:32b', label: 'Ollama' }] }) } as never);
    expect(Object.keys(joined).sort()).toEqual(['account', 'id', 'models', 'name', 'online', 'ready']);
    expect(joined.models).toEqual(['qwen3:32b, a local model']);
  });
});
