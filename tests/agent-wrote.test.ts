import { describe, expect, it } from 'vitest';
import { agentMessage } from '../src/core/agent-message.js';
import { generateIdentity } from '../src/net/crypto.js';
import { fillItemOf, signDm, takeFillItem } from '../src/net/mesh/dm-fill.js';
import { parseExtras } from '../src/net/mesh/extras.js';
import { agentWrote } from '../src/shared/agent-wrote.js';

const codex = { runtime: 'codex', label: 'Codex' };

describe('a message an agent wrote for its owner', () => {
  it('is told by its line, and by its mark when the author goes by another name now', () => {
    const text = agentMessage('Kayra', 'Hi Safa,\n\nany news?', codex);
    expect(agentWrote(text, 'kayra', undefined)).toEqual({ text: 'Hi Safa,\n\nany news?', agent: codex });
    expect(agentWrote(text, 'Kayra U.', { ...codex, model: 'gpt-5' })).toEqual({ text: 'Hi Safa,\n\nany news?', agent: { ...codex, model: 'gpt-5' } });
    // Before marks: always Claude.
    expect(agentWrote("Kayra's Claude, for Kayra:\n\nhi", 'Kayra', undefined)?.agent.runtime).toBe('claude');
  });

  it("someone else's line, a line further down, or a mark without a line changes nothing", () => {
    expect(agentWrote(agentMessage('Kayra', 'hi'), 'Safa', undefined)).toBeUndefined();
    expect(agentWrote("Kayra's Claude, for Safa:\n\nhi", 'Kayra', codex)).toBeUndefined();
    expect(agentWrote(`look:\n${agentMessage('Kayra', 'hi')}`, 'Kayra', undefined)).toBeUndefined();
    expect(agentWrote('hi', 'Kayra', codex)).toBeUndefined();
  });

  it('a malformed mark is dropped alone', () => {
    expect(parseExtras({ wrote: { agent: { runtime: '../x', label: '' } }, claude: { for: 'm1' } })).toEqual({ claude: { for: 'm1' } });
    expect(parseExtras({ wrote: { agent: codex } })).toEqual({ wrote: { agent: codex } });
  });

  it('comes back from a friend on an older Beluga, which drops the mark, with its signature still good', () => {
    const identity = generateIdentity();
    const dm = { id: 'message-0001', from: 'me', to: 'pal', text: agentMessage('Kayra', 'hi', codex), ts: 5, x: { wrote: { agent: codex } } };
    const { x: _dropped, ...item } = fillItemOf({ ...dm, sig: signDm(identity, dm) });
    expect(takeFillItem(item, 'pal', 'me', identity.publicKey)).toMatchObject({ text: dm.text });
    expect(takeFillItem({ ...item, text: 'forged' }, 'pal', 'me', identity.publicKey)).toBeUndefined();
  });
});
