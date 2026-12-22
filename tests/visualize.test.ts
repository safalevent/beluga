import { describe, expect, it } from 'vitest';
import { buildGraphAppend } from '../src/agent/graph-prompt.js';
import { parseGraph } from '../src/shared/graph-spec.js';

/** /visualize and what Claude is told about graphs. */

describe('graph instructions', () => {
  it("their example is a graph that parses", () => {
    const example = /```beluga-graph\n([\s\S]*?)```/.exec(buildGraphAppend())?.[1] ?? '';
    const parsed = parseGraph(example);
    expect(parsed.ok && parsed.warnings).toEqual([]);
  });
});
