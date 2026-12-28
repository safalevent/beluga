import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MacAssistant } from '../src/core/assistant/assistant.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { decideTool } from '../src/agent/policy.js';
import type { SentinelPlaces } from '../src/core/sentinel/runner.js';
import { Store, initialState } from '../src/core/store.js';
import type { AgentRef } from '../src/protocol.js';
import { type Asked, fakePlaces, setup, until } from './sentinel-fakes.js';

/**
 * BLG-566: an hourly sentinel stopped on its 30th run, because each run opened a Your Mac chat and
 * Open chats (30) refused the next. A run's chat is its run's now: not a tab, not counted, and each
 * sentinel keeps the runs' chats it's told to (every run, failed runs only, the latest only).
 */

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-keep-chats-'));

function store(chatLimit: number): Store {
  const s = new Store(initialState('room', 'auto'));
  s.dispatch({ type: 'identity', selfId: 'me', isHost: true, home: '/Users/k' });
  s.dispatch({ type: 'prefs', prefs: { chatLimit } });
  return s;
}

/** Fake places that record what was put away and what a Your Mac chat was asked to run on. */
function places(changes = false) {
  const p = fakePlaces({ changes });
  const putAway: string[] = [];
  const macAgents: Array<AgentRef | undefined> = [];
  const all: SentinelPlaces = {
    ...p.places,
    macChat: (run) => {
      macAgents.push(run?.agent);
      return p.places.macChat(run);
    },
    putAway: async (channel) => (putAway.push(channel), true),
  };
  return { places: all, putAway, macAgents };
}

async function runOnce(s: ReturnType<typeof setup>, id: string): Promise<string> {
  const run = s.sentinels.start(id, 'you');
  await until(() => !['queued', 'running'].includes(s.sentinels.runGet(run.id).run.state));
  return run.id;
}

describe('a sentinel keeps the runs’ chats it’s told to', () => {
  const step = { kind: 'claude' as const, name: 'Look', where: 'project' as const, prompt: 'Look' };

  it('never puts a worktree away: its work is yours', async () => {
    const p = places(true);
    const s = setup({ reply: () => 'ok', places: p.places, changes: true });
    const made = s.sentinels.create({ name: 'Fixer', projectId: 'api', access: 'work', steps: [{ ...step, where: 'worktree' }], keepChats: 'failed' });
    const id = await runOnce(s, made.id);
    expect(s.sentinels.runGet(id).run.worktreeId).toBeDefined();
    expect(p.putAway).toEqual([]);
  });
});

/** BLG-571: deleting a chat that ran on Codex drops Codex's thread, as Claude's transcript is dropped. */
describe('a deleted chat takes its agent’s record with it', () => {
  function rollout(home: string, thread: string): string {
    const dir = path.join(home, 'sessions', '2026', '11', '01');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `rollout-2026-11-01T10-00-00-${thread}.jsonl`);
    writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload: { id: thread, cwd: '/w' } })}\n`);
    return file;
  }

  function codexStore(): Store {
    const s = store(30);
    s.dispatch({ type: 'prefs', prefs: { defaultAgent: { runtime: 'codex', label: 'Codex' } } });
    return s;
  }

  it('Your Mac: Codex’s thread goes, another thread stays', async () => {
    const codex = tmp();
    const mine = rollout(codex, 'thread-mine');
    const other = rollout(codex, 'thread-other');
    const m = new MacAssistant({ store: codexStore(), dir: tmp(), selfId: () => 'me', system: pretendSystem(), claudeDir: tmp(), codexDir: codex });
    const id = m.newChat({ auto: true });
    m.place(`mac:assistant:${id}`).onSession?.('thread-mine');
    await m.deleteChat(id);
    expect(existsSync(mine)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });
});

/** BLG-577: delete a run's chat, or the whole run, as you ask: on its page or through your agent. */
describe('deleting what a run left', () => {
  const step = { kind: 'claude' as const, name: 'Look', where: 'project' as const, prompt: 'Look' };

  function withDelete(threads = false) {
    const p = places();
    const deleted: string[] = [];
    const all: SentinelPlaces = { ...p.places, deleteChat: async (channel) => (threads ? 'archived' : (deleted.push(channel), 'deleted')) };
    return { places: all, deleted };
  }

  it('a run whose chat has threads: the chat is archived, and neither it nor the run is deleted', async () => {
    for (const what of ['chat', 'run'] as const) {
      const p = withDelete(true);
      const s = setup({ reply: () => 'All good', places: p.places });
      const made = s.sentinels.create({ name: 'Hourly', projectId: 'api', steps: [step] });
      const id = await runOnce(s, made.id);
      expect(await s.sentinels.runDelete(id, what)).toBe('archived');
      const after = s.sentinels.runGet(id);
      expect(after.run).toMatchObject({ putAway: true, chatArchived: true });
      expect(after.run.chatDeleted).toBeUndefined();
      expect(after.report).toContain('All good');
      expect(await s.sentinels.runsDelete(made.id, { runs: [id] }, 'run')).toEqual({ deleted: 0, archived: 1 });
    }
  });

  it.each([
    ['Your Mac first', ['mac', 'project']],
    ['the project first', ['project', 'mac']],
  ] as const)('a run with two chats, one with threads: neither is deleted (%s)', async (_order, wheres) => {
    for (const what of ['chat', 'run'] as const) {
      const p = withDelete();
      const held = (channel: string): boolean => channel.startsWith('ws:');
      const archived: string[] = [];
      const all: SentinelPlaces = { ...p.places, hasThreads: held, deleteChat: async (channel) => (held(channel) ? (archived.push(channel), 'archived') : p.places.deleteChat!(channel)) };
      const s = setup({ reply: () => 'All good', places: all });
      const made = s.sentinels.create({ name: 'Hourly', projectId: 'api', steps: wheres.map((where) => ({ ...step, name: where, where })) });
      const id = await runOnce(s, made.id);
      const chats = s.sentinels.runGet(id).run.steps.map((x) => x.channel!);
      expect(new Set(chats.map((c) => c.split(':')[0]))).toEqual(new Set(['mac', 'ws']));
      expect(await s.sentinels.runsDelete(made.id, { runs: [id] }, what)).toEqual({ deleted: 0, archived: 1 });
      expect(p.deleted).toEqual([]);
      expect(archived).toEqual(chats.filter(held));
      const { run } = s.sentinels.runGet(id);
      expect(run.chatArchived).toBe(true);
      // The other chat is still there, so the run's page still offers it.
      expect(run.putAway).toBeUndefined();
    }
  });

  it('putting a run’s chats away deletes no Your Mac chat while the project chat has to stay', async () => {
    let free = false;
    const deleted: string[] = [];
    const p = places();
    const s = setup({ reply: () => 'ok', places: { ...p.places, putAway: async (channel) => (channel.startsWith('ws:') ? free : (deleted.push(channel), true)) } });
    const made = s.sentinels.create({ name: 'Hourly', projectId: 'api', steps: [{ ...step, where: 'mac' }, step], keepChats: 'failed' });
    const id = await runOnce(s, made.id);
    await new Promise((r) => setTimeout(r, 50));
    expect(deleted).toEqual([]);
    free = true;
    await runOnce(s, made.id);
    await until(() => s.sentinels.runGet(id).run.putAway === true);
    expect(deleted).toContain(s.sentinels.runGet(id).run.steps[0]!.channel);
  });

  it('your agent: lists the runs, then deletes those that went fine, through your approval', async () => {
    const p = withDelete();
    let n = 0;
    const s = setup({
      places: p.places,
      reply: (a: Asked) => {
        if (++n !== 2) return 'ok';
        queueMicrotask(() => a.fail('It broke'));
        return undefined;
      },
    });
    const made = s.sentinels.create({ name: 'Hourly', projectId: 'api', steps: [step] });
    for (let i = 0; i < 3; i++) await runOnce(s, made.id);
    const tools = s.sentinels.forRun('ws:elsewhere', 'p-me')!.tools;
    expect(tools.runs('Hourly')).toMatch(/3 runs, newest first/);
    expect(await tools.deleteRuns('Hourly', { state: 'done' }, 'run')).toMatch(/Deleted 2 runs/);
    expect(s.store.getState().sentinel.runs.filter((r) => r.sentinelId === made.id).map((r) => r.state)).toEqual(['failed']);
    await expect(tools.deleteRuns('Hourly', {}, 'chat')).rejects.toThrow(/Say which runs/);
    expect(decideTool('mcp__beluga_sentinel__sentinel_delete_runs', {}, { cwd: '/tmp', roots: [], autoEdit: false })).toBe('allow');
  });
});
