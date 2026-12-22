import { describe, expect, it, vi } from 'vitest';
import { guardedBackend } from '../src/agent/runtime/guard.js';
import type { AgentRunInput } from '../src/agent/types.js';
import type { RuntimeCapabilities } from '../src/agent/runtime/types.js';

describe('the runtime seam', () => {
  it('registers Claude, gating every tool, as the default runtime', async () => {
    const { runtimeFor } = await import('../src/agent/runtime/registry.js');
    expect(runtimeFor()?.id).toBe('claude');
    expect(runtimeFor('claude')?.capabilities.canGateEveryTool).toBe(true);
    expect(runtimeFor('codex')?.capabilities.canGateEveryTool).toBe(false);
    expect(runtimeFor('nope')).toBeUndefined();
  });
});

describe('guardedBackend', () => {
  const caps = (canGateEveryTool: boolean, hasSandbox = false) => ({ canGateEveryTool, hasSandbox }) as RuntimeCapabilities;
  const input = (extra: Partial<AgentRunInput> = {}) => ({ prompt: 'hi', ...extra }) as AgentRunInput;

  it('runs one that cannot gate sandboxed, keeping its other abilities', async () => {
    const run = vi.fn(async (_: AgentRunInput) => 'ok');
    const guarded = guardedBackend({ run, nameTask: async () => 'name' }, caps(false));
    expect(await guarded.run(input())).toBe('ok');
    expect(run.mock.calls[0]?.[0].sandbox).toBe(true);
    expect(await guarded.nameTask?.('x')).toBe('name');
  });

  it("refuses a friend's task and a guest on one that cannot gate", async () => {
    const run = vi.fn(async () => 'ok');
    const guarded = guardedBackend({ run }, caps(false));
    await expect(guarded.run(input({ vetTool: () => undefined }))).rejects.toThrow(/friends/);
    await expect(guarded.run(input({ guest: true }))).rejects.toThrow(/guests/);
    expect(run).not.toHaveBeenCalled();
  });
});
