import { describe, expect, it } from 'vitest';
import { COMPANION_API } from '../src/ipc/companion-api.js';
import type { AgentRef } from '../src/protocol.js';

/** BLG-498: a new task or plan from the phone says who works it (none: your default agent). */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex', model: 'gpt-5.5' };

describe('a new task’s agent from the phone', () => {
  it('companion.addTask takes `agent` for the whole message, never inside one of its drafts', () => {
    const args = COMPANION_API['companion.addTask'].args;
    const draft = { projectId: 'p1', title: 'Retry webhooks', goal: '', acceptance: [], labels: [] };
    expect(args.parse([{ ...draft, agent: CODEX }])[0].agent).toEqual(CODEX);
    expect(args.parse([draft])[0].agent).toBeUndefined();
    expect(args.safeParse([{ ...draft, more: [{ title: 'b', goal: '', acceptance: [], labels: [], agent: CODEX }] }]).success).toBe(false);
  });
});
