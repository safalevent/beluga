import { describe, expect, it } from 'vitest';
import { type Actor, actorName } from '../src/core/board/model.js';
import { ActorSchema } from '../src/core/team/protocol.js';
import { LinkMessage } from '../src/net/mesh/wire.js';
import type { AgentRef } from '../src/protocol.js';

/**
 * BLG-498: activity says which agent did it, so screens show the real agent's mark (Codex's, a
 * local model's), not Claude's for everyone. Older entries and older Macs leave it out: Claude.
 */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex', model: 'gpt-5' };
const LOCAL: AgentRef = { runtime: 'local', label: 'Local model' };

describe('the board records which agent did it (BLG-498)', () => {
  it('names the agent it recorded; an older entry (no agent) reads as Claude', () => {
    const codex: Actor = { kind: 'claude', owner: 'p-me', ownerName: 'Kay', agent: CODEX };
    const theirs: Actor = { kind: 'claude', owner: 'p-mia', ownerName: 'Mia', agent: LOCAL };
    const old: Actor = { kind: 'claude', owner: 'p-mia', ownerName: 'Mia' };
    expect([actorName(codex, 'p-me'), actorName(theirs, 'p-me'), actorName(old, 'p-me')]).toEqual(['Your Codex', "Mia's Local model", "Mia's Claude"]);
  });

  it('teammates’ boards carry it; an older Mac’s line has none, and a bad one is dropped, not the line', () => {
    const peer = 'a'.repeat(32);
    expect(ActorSchema.parse({ kind: 'claude', owner: peer, ownerName: 'Mia', agent: CODEX })).toEqual({ kind: 'claude', owner: peer, ownerName: 'Mia', agent: CODEX });
    expect(ActorSchema.parse({ kind: 'claude', owner: peer, ownerName: 'Mia' })).toEqual({ kind: 'claude', owner: peer, ownerName: 'Mia' });
    expect(ActorSchema.parse({ kind: 'claude', owner: peer, ownerName: 'Mia', agent: { runtime: 'NOT OK' } })).toEqual({ kind: 'claude', owner: peer, ownerName: 'Mia' });
  });
});

describe('“answering…” says which agent (BLG-498)', () => {
  it('the live frame carries the agent; an older Mac’s has none', () => {
    expect(LinkMessage.parse({ t: 'live', for: 'm1', state: 'thinking', agent: CODEX })).toMatchObject({ agent: CODEX });
    expect(LinkMessage.parse({ t: 'live', for: 'm1', state: 'thinking' })).not.toHaveProperty('agent');
  });
});
