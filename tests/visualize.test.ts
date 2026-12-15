import { describe, expect, it } from 'vitest';
import { buildGraphAppend } from '../src/agent/graph-prompt.js';
import { runCommand } from '../src/core/commands.js';
import type { Session } from '../src/core/session.js';
import { parseGraph } from '../src/shared/graph-spec.js';

/** /visualize and what Claude is told about graphs. */

function fakeSession(shared?: { role: string }) {
  const said: Array<[string, string]> = [];
  const asked: Array<[string, string, boolean]> = [];
  const session = {
    store: { getState: () => ({ planMode: {} }) },
    sharing: { sharedFor: () => shared },
    workspaces: { ensureLoaded: (id: string) => void said.push([`(loaded ${id})`, '']) },
    sendChat: (text: string, _byAgent: boolean, channel: string) => void said.push([text, channel]),
    askOwnClaude: (prompt: string, channel: string, _urgent: boolean, echo: boolean) => void asked.push([prompt, channel, echo]),
  } as unknown as Session;
  return { session, said, asked };
}

describe('/visualize', () => {
  it('shows what you asked in words and gives Claude the full ask', () => {
    const { session, said, asked } = fakeSession();
    runCommand(session, 'visualize', ['how', 'auth', 'works'], 'ws:1');
    expect(said).toEqual([
      ['(loaded 1)', ''],
      ['Visualize how auth works', 'ws:1'],
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]![0]).toContain('Visualize how auth works as an interactive graph');
    expect(asked[0]![0]).toContain('beluga-graph');
    expect(asked[0]!.slice(1)).toEqual(['ws:1', false]);
  });

  it("says nothing in a workspace you can only follow (askOwnClaude explains why)", () => {
    const { session, said, asked } = fakeSession({ role: 'watch' });
    runCommand(session, 'visualize', ['x'], 'ws:theirs');
    expect(said).toEqual([]);
    expect(asked).toHaveLength(1);
  });
});

describe('graph instructions', () => {
  it("their example is a graph that parses", () => {
    const example = /```beluga-graph\n([\s\S]*?)```/.exec(buildGraphAppend())?.[1] ?? '';
    const parsed = parseGraph(example);
    expect(parsed.ok && parsed.warnings).toEqual([]);
  });
});
