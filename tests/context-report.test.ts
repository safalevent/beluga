import { describe, expect, it } from 'vitest';
import { ContextReport } from '../src/agent/context-report.js';

type Sent = { kind: 'context' | 'compact'; data: Record<string, unknown> };

function report(model?: string) {
  const sent: Sent[] = [];
  const r = new ContextReport((kind, text) => sent.push({ kind, data: JSON.parse(text) as Record<string, unknown> }), model);
  return { r, sent };
}

describe('the live context report', () => {

  it('pairs a summary that arrives before its boundary, or in Claude Code’s continuation message', () => {
    const early = report();
    early.r.summary('Early summary');
    early.r.observe({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 100_000 } });
    expect(early.sent).toEqual([{ kind: 'compact', data: { pre: 100_000, post: 0, trigger: 'manual', key: 'c1', window: 200_000, summary: 'Early summary' } }]);

    const later = report();
    later.r.observe({ type: 'system', subtype: 'compact_boundary', uuid: 'b-2', compact_metadata: { trigger: 'manual', pre_tokens: 90_000, post_tokens: 9_000 } });
    later.r.observe({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'This session is being continued from a previous conversation. Summary: …' }] } });
    later.r.observe({ type: 'user', parent_tool_use_id: null, message: { content: 'an ordinary message' } });
    expect(later.sent.at(-1)).toEqual({ kind: 'compact', data: { key: 'b-2', summary: 'This session is being continued from a previous conversation. Summary: …' } });
    expect(later.sent).toHaveLength(2);
  });

  it('clears "compacting" when Claude Code says the compaction failed', () => {
    const { r, sent } = report();
    r.observe({ type: 'system', subtype: 'status', status: 'compacting' });
    r.observe({ type: 'system', subtype: 'status', status: null, compact_result: 'failed' });
    expect(sent.at(-1)).toEqual({ kind: 'context', data: { compacting: false, window: 200_000 } });
  });
});
