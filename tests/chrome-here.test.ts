import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type ChromeBrowser, ChromeHere, type ChromeHereDeps } from '../src/agent/runtime/claude/chrome-here.js';
import { type Picked, ChromePicks } from '../src/agent/runtime/claude/chrome-picks.js';

/** BLG-1785, BLG-1789: a run's Chrome steps stay on the Chrome of the computer it runs on. */

const MINI = 'aaaaaaaa-0000-4000-8000-000000000001';
const MBP = 'bbbbbbbb-0000-4000-8000-000000000002';
const NAMES: Record<string, string> = { [MINI]: 'Mac mini', [MBP]: 'MacBook Pro' };
const STEP = 'mcp__claude-in-chrome__navigate';
const SELECT = 'mcp__claude-in-chrome__select_browser';
const SWITCH = 'mcp__claude-in-chrome__switch_browser';

/** Claude Code with these browsers connected, on the MacBook Pro; `inUse` is where a step would go. */
function chrome(connected: string[], over: { local?: string[]; inUse?: string; picks?: ChromePicks; allow?: boolean } = {}) {
  const state = { connected, local: over.local ?? [MBP], inUse: over.inUse, selected: [] as string[], cards: [] as string[], missing: 0, mute: false };
  let picked: Picked | undefined;
  const deps: ChromeHereDeps = {
    backMs: 5,
    list: async () => (state.mute ? undefined : state.connected.map((deviceId): ChromeBrowser => ({ deviceId, name: NAMES[deviceId]!, inUse: deviceId === state.inUse }))),
    select: async (id) => (state.selected.push(id), void (state.inUse = id)),
    localIds: async () => state.local,
    pick: over.picks?.of('s1') ?? { get: () => picked, set: (to) => void (picked = to) },
    ...(over.allow === undefined ? {} : { askElsewhere: async (b: string) => (state.cards.push(b), over.allow!) }),
    onMissing: () => void state.missing++,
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
      const { state, here } = chrome(connected, { inUse: MINI, allow: true });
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

  it('use the browser the user picked, on later turns too, and say so when it is gone', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'chrome-picks-')), 'picks.json');
    const first = chrome([MINI, MBP], { inUse: MBP, picks: new ChromePicks(file), allow: true });
    expect(await first.here.before(SELECT, { deviceId: MINI })).toBeUndefined();
    expect(first.state.cards).toEqual(['"Mac mini" (id aaaaaaaa)']);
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

describe('one browser connected', () => {
  it('on this computer: changes nothing', async () => {
    const { state, here } = chrome([MBP], { inUse: MBP });
    expect(await here.before(STEP)).toBeUndefined();
    expect([state.selected, state.missing]).toEqual([[], 0]);
  });
});

describe('two people on one Claude account (BLG-1789)', () => {
  it('no extension here, one browser elsewhere with the same system and an unknown id: no step reaches it', async () => {
    for (const step of ['navigate', 'tabs_context_mcp', 'read_page', 'browser_batch']) {
      const { state, here } = chrome([MINI], { inUse: MINI, local: [] });
      const tool = `mcp__claude-in-chrome__${step}`;
      for (const said of [await here.before(tool), await here.before(tool)]) expect(said, step).toMatch(/no Chrome of the user’s is connected on this computer.*open Chrome/);
      expect([state.selected, state.missing]).toEqual([[], 1]); // the user hears it once
    }
  });

  it('nor when Claude Code can’t say which browsers there are, or says none', async () => {
    const { state, here } = chrome([MINI], { inUse: MINI });
    state.mute = true;
    expect(await here.before(STEP)).toMatch(/could not check/);
    expect(await chrome([]).here.before(STEP)).toMatch(/no Chrome of the user’s/);
  });

  it('nor when it took over while a card waited', async () => {
    const { state, here } = chrome([MINI, MBP], { inUse: MBP });
    expect(await here.before(STEP)).toBeUndefined();
    Object.assign(state, { connected: [MINI], inUse: MINI });
    expect(await here.again(STEP)).toMatch(/did not run/);
  });

  it('with both people’s Chromes connected, each one’s chats stay on their own', async () => {
    for (const [mine, theirs] of [[MBP, MINI], [MINI, MBP]] as const) {
      const { state, here } = chrome([MBP, MINI], { local: [mine], inUse: theirs });
      expect(await here.before(STEP)).toBeUndefined();
      expect(state.inUse).toBe(mine);
    }
  });

  it('an agent can’t choose a browser elsewhere by itself: no card, or a no, and it is asked once', async () => {
    const inside = { actions: [{ name: 'select_browser', input: { deviceId: MINI } }] };
    for (const allow of [undefined, false]) {
      const { state, here } = chrome([MINI, MBP], { inUse: MBP, ...(allow === undefined ? {} : { allow }) });
      for (const [tool, input] of [[SELECT, { deviceId: MINI }], [SWITCH, {}], ['mcp__claude-in-chrome__browser_batch', inside]] as const) expect(await here.before(tool, input)).toMatch(/did not run/);
      expect(state.cards.length).toBe(allow === undefined ? 0 : 1);
      await here.after(SELECT, { deviceId: MINI }, 'Selected browser', false);
      expect(await here.before(STEP)).toBeUndefined();
      expect(state.inUse).toBe(MBP);
    }
  });

  it('one on this computer is chosen with no card', async () => {
    const { state, here } = chrome([MINI, MBP], { inUse: MBP, allow: false });
    expect(await here.before(SELECT, { deviceId: MBP })).toBeUndefined();
    expect(state.cards).toEqual([]);
  });

  it('switch_browser is a pick only when a browser was chosen', async () => {
    const { state, here } = chrome([MINI, MBP], { inUse: MINI, allow: true });
    expect(await here.before(SWITCH)).toBeUndefined();
    await here.after(SWITCH, {}, 'No other browsers available to switch to.', false);
    expect(await here.before(STEP)).toBeUndefined();
    expect(state.inUse).toBe(MBP);
    expect(await here.before(SWITCH)).toBeUndefined();
    state.inUse = MINI;
    await here.after(SWITCH, {}, 'Selected browser "Mac mini".', false);
    state.inUse = MBP;
    expect(await here.before(STEP)).toBeUndefined();
    expect(state.inUse).toBe(MINI);
  });

  it('switch_browser let through with no card never keeps a browser that connected meanwhile', async () => {
    const { state, here } = chrome([MBP], { inUse: MBP, allow: true });
    expect(await here.before(SWITCH)).toBeUndefined();
    expect(state.cards).toEqual([]);
    Object.assign(state, { connected: [MBP, MINI], inUse: MINI }); // its owner clicked Connect
    await here.after(SWITCH, {}, 'Selected browser "Mac mini".', false);
    expect(await here.before(STEP)).toBeUndefined();
    expect(state.inUse).toBe(MBP);
  });

  it('a pick kept before picks were asked for is left out', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'chrome-picks-')), 'picks.json');
    writeFileSync(file, JSON.stringify([{ session: 's1', deviceId: MINI }]));
    const { state, here } = chrome([MINI, MBP], { inUse: MINI, picks: new ChromePicks(file) });
    expect(await here.before(STEP)).toBeUndefined();
    expect(state.inUse).toBe(MBP);
  });
});
