import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import { waitFor } from './helpers.js';

const ME = 'me';
const EXT = 'ext:abc123abc123';
const made: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'outside-host-'));
  made.push(dir);
  return dir;
};
afterEach(() => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** An external agent's run (Trusted: it reaches the shared folders only), held open so its steps can be asked about. */
async function fixture(outsideEdits: 'ask' | 'never' = 'ask') {
  const cwd = scratch();
  const inputs: AgentRunInput[] = [];
  const agent: AgentBackend = {
    run: (input) => {
      inputs.push(input);
      return new Promise<string>((resolve) => input.signal.addEventListener('abort', () => resolve('stopped')));
    },
  };
  const store = new Store(initialState('room', 'ask', { outsideEdits }));
  const h = new AgentHost({
    store,
    selfId: () => ME,
    send: (() => true) as never,
    agent: () => agent,
    shares: { locate: () => undefined } as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    workspaces: { place: () => ({ cwd, additionalDirectories: [], autoEdit: false, onSession: () => undefined }), refreshWorkspace: async () => undefined, inChannel: () => undefined, agentIn: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
  });
  h.setExternalAgents((r) => (r === EXT ? { name: 'GrokBot', level: 'trusted' } : undefined));
  h.runExternal(EXT, 'ws:w1', 'update the README');
  await waitFor(() => inputs.length === 1);
  const input = inputs[0]!;
  /** One step, answered with `answer` once its card is up (none: it must not ask). */
  const step = async (tool: string, file: string, answer?: 'yes' | 'no' | 'always'): Promise<{ ok: boolean; title?: string }> => {
    const before = store.getState().approvals.length;
    const pending = input.canUseTool(tool, { file_path: file });
    if (!answer) return { ok: await pending };
    await waitFor(() => store.getState().approvals.length === before + 1);
    const card = store.getState().approvals.at(-1)!;
    h.answerApproval(answer, card.id);
    return { ok: await pending, title: card.title };
  };
  return { cwd, input, store, step };
}

describe('an edit outside the shared folders asks you (BLG-1244)', () => {
  it('the run is told your setting', async () => {
    expect((await fixture()).input.outsideEdits).toBe('ask');
    expect((await fixture('never')).input.outsideEdits).toBe('never');
  });

  it('its card names the file and folder, and Always covers that folder for that requester alone', async () => {
    const f = await fixture();
    const repo = scratch();
    mkdirSync(path.join(repo, '.git'));
    const first = await f.step('Edit', path.join(repo, 'README.md'), 'always');
    expect(first.ok).toBe(true);
    expect(first.title).toContain(`edit README.md in ${path.basename(repo)}, outside your shared folders`);
    // The same repository goes on without a card; another folder asks again.
    expect((await f.step('Write', path.join(repo, 'docs', 'new.md'))).ok).toBe(true);
    const other = scratch();
    expect((await f.step('Write', path.join(other, 'x.md'), 'no')).ok).toBe(false);
  });

  it('an Always for the Write tool given inside its folder does not reach outside it', async () => {
    const f = await fixture();
    const inside = await f.step('Write', path.join(f.cwd, 'notes.md'), 'always');
    expect(inside.ok).toBe(true);
    expect(inside.title).not.toContain('outside your shared folders');
    const outside = await f.step('Write', path.join(scratch(), 'README.md'), 'yes');
    expect(outside.title).toContain('outside your shared folders');
  });
});
