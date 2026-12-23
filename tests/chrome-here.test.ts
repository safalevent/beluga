import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type ChromeBrowser, ChromeHere, type ChromeHereDeps } from '../src/agent/runtime/claude/chrome-here.js';
import { LocalChromes } from '../src/agent/runtime/claude/chrome-local-ids.js';
import { ChromePicks } from '../src/agent/runtime/claude/chrome-picks.js';

/** BLG-1785: a run's Chrome steps stay on the Chrome of the computer it runs on. */

const MINI = 'aaaaaaaa-0000-4000-8000-000000000001';
const MBP = 'bbbbbbbb-0000-4000-8000-000000000002';
const NAMES: Record<string, string> = { [MINI]: 'Mac mini', [MBP]: 'MacBook Pro' };
const STEP = 'mcp__claude-in-chrome__navigate';
const SELECT = 'mcp__claude-in-chrome__select_browser';

/** Claude Code with these browsers connected, on the MacBook Pro; `inUse` is where a step would go. */
function chrome(connected: string[], over: { local?: string[]; inUse?: string; os?: string; picks?: ChromePicks } = {}) {
  const state = { connected, local: over.local ?? [MBP], inUse: over.inUse, selected: [] as string[] };
  let picked: string | undefined;
  const deps: ChromeHereDeps = {
    platform: 'darwin',
    backMs: 5,
    list: async () => state.connected.map((deviceId): ChromeBrowser => ({ deviceId, name: NAMES[deviceId]!, osPlatform: over.os ?? 'macOS', inUse: deviceId === state.inUse })),
    select: async (id) => (state.selected.push(id), (state.inUse = id), true),
    localIds: async () => state.local,
    pick: over.picks?.of('s1') ?? { get: () => picked, set: (id) => void (picked = id) },
  };
  return { state, here: new ChromeHere(deps) };
}

describe('Chrome steps with two computers connected', () => {
  it('go to this computer’s Chrome, though Claude Code would use the other, and come back when it moves', async () => {
    const { state, here } = chrome([MINI, MBP], { inUse: MINI });
    expect(await here.before(STEP)).toBeUndefined();
    expect(state.inUse).toBe(MBP);
    expect(await here.before(STEP)).toBeUndefined();
    expect(state.selected).toEqual([MBP]);
    state.inUse = MINI; // another session's pick, or a dropped connection
    expect(await here.before(STEP)).toBeUndefined();
    expect(state.inUse).toBe(MBP);
  });

  it('stop with what to do when this computer’s Chrome is not connected, and never use the other', async () => {
    for (const connected of [[MINI], [MINI, 'cccccccc-0000-4000-8000-000000000003']]) {
      const { state, here } = chrome(connected, { inUse: MINI });
      const said = await here.before(STEP);
      expect(said).toContain('Mac mini');
      expect(said).toContain('select_browser');
      expect(state.selected).toEqual([]);
    }
  });

  it('wait for this computer’s Chrome when its connection drops for a moment', async () => {
    const { state, here } = chrome([MINI], { inUse: MINI });
    const step = here.before(STEP);
    state.connected = [MINI, MBP];
    expect(await step).toBeUndefined();
    expect(state.inUse).toBe(MBP);
  });

  it('stop when several are connected and none can be told to be here', async () => {
    const { here } = chrome([MINI, MBP], { local: [], inUse: MINI });
    expect(await here.before(STEP)).toMatch(/can’t tell/);
  });

  it('use the browser the user picked, on later turns too, and say so when it is gone', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'chrome-picks-')), 'picks.json');
    const first = chrome([MINI, MBP], { inUse: MBP, picks: new ChromePicks(file) });
    expect(await first.here.before(SELECT)).toBeUndefined();
    await first.here.after(SELECT, { deviceId: MINI }, 'Selected browser', false);
    // The next turn: a new Claude Code, and Beluga may have restarted.
    const next = chrome([MINI, MBP], { inUse: MBP, picks: new ChromePicks(file) });
    expect(await next.here.before(STEP)).toBeUndefined();
    expect(next.state.inUse).toBe(MINI);
    next.state.connected = [MBP];
    expect(await next.here.before(STEP)).toMatch(/picked/);
  });

  it('a pick that failed is not kept', async () => {
    const { state, here } = chrome([MINI, MBP], { inUse: MBP });
    await here.after(SELECT, { deviceId: MINI }, 'not connected', true);
    await here.before(STEP);
    expect(state.inUse).toBe(MBP);
  });

  it('say that two Chromes may share one id when tabs vanish, then stop', async () => {
    const { here } = chrome([MBP], { inUse: MBP });
    const lost = 'Tab 12 is not in Claude\'s tab group for this session';
    expect(await here.after(STEP, { tabId: 12 }, lost, true)).toMatch(/same id/);
    expect(await here.before(STEP)).toBeUndefined();
    await here.after(STEP, { tabId: 12 }, lost, true);
    expect(await here.before(STEP)).toMatch(/same id/);
  });
});

describe('this computer’s Chrome ids', () => {
  it('are remembered while Chrome is closed, so the other computer’s Chrome is not taken for this one', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'chrome-here-')), 'here.json');
    expect(await new LocalChromes(file, async () => [MBP]).ids()).toEqual([MBP]);
    const local = [...(await new LocalChromes(file, async () => []).ids())]; // closed, after a restart
    expect(local).toEqual([MBP]);
    expect(await chrome([MINI], { inUse: MINI, local }).here.before(STEP)).toContain('open Chrome here');
  });
});

describe('one browser connected', () => {
  it('changes nothing', async () => {
    for (const local of [[MBP], []]) {
      const { state, here } = chrome([MBP], { inUse: MBP, local });
      expect(await here.before(STEP)).toBeUndefined();
      expect(state.selected).toEqual([]);
    }
    expect(await chrome([]).here.before(STEP)).toBeUndefined();
  });

  it('but one on another system is another computer', async () => {
    expect(await chrome([MINI], { inUse: MINI, local: [], os: 'Windows' }).here.before(STEP)).toContain('Mac mini');
  });
});
