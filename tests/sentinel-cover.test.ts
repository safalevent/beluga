import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { botChannel } from '../src/core/sentinel/bot.js';
import { type CoverContext, coversNow, missingThere, sameWork, waitsHere, whatIsCovered } from '../src/core/sentinel/cover.js';
import { COVER_ACK_MAX, CoverSay, type CoverSayOf } from '../src/core/sentinel/cover-model.js';
import type { Run, Sentinel, SentinelDraft, Step } from '../src/core/sentinel/model.js';
import type { SentinelGitHub } from '../src/core/sentinel/runner.js';
import { Sentinels, type SentinelsDeps } from '../src/core/sentinel/sentinels.js';
import { Store, initialState } from '../src/core/store.js';
import { CoverHere } from '../src/factory/cover-here.js';
import { CoverHome } from '../src/factory/cover-home.js';
import { sideStore } from '../src/factory/cover-store.js';
import type { FactoryView } from '../src/shared/factory.js';
import { type Asked, fakeClaude, fakePlaces, fakeShell, project, setup, until } from './sentinel-fakes.js';

/** A factory covers for a computer while it is off (BLG-1810, src/core/sentinel/cover.ts). */

const FACTORY = 'f'.repeat(64);
const ME = { id: 'p-member-0000000000', name: 'Kay' };
const at = (text: string): number => Date.parse(`2026-03-${text}:00Z`);
const daily = { kind: 'schedule', every: 'day', at: '09:00', missed: 'catch-up' } as const;
const look: SentinelDraft = { name: 'Morning look', projectId: 'api', trigger: daily, access: 'look', steps: [{ kind: 'claude', name: 'Look', where: 'project', prompt: 'What changed?' }] };

const stops: Array<() => void> = [];
afterEach(() => stops.splice(0).forEach((stop) => stop()));

/** A member's computer and the factory that covers for it: two engines, one clock, a link that can be cut. */
function pair(start: number, o: { readonly tz?: string; readonly file?: string; readonly packageMax?: number; /** What the factory answers, changed on its way. */ readonly lies?: (method: string, value: unknown) => unknown; readonly there?: Partial<SentinelsDeps>; readonly here?: Partial<SentinelsDeps>; readonly answer?: (a: Asked) => string | undefined } = {}) {
  const clock = { t: start };
  const link = { up: true };
  const has = { v: 'one' };
  const pref = { v: FACTORY };
  const plan: { v?: number } = { v: 10 };
  const said: CoverSayOf[] = [];
  const asked: string[][] = [];
  const now = (): number => clock.t;
  const box = new Store(initialState('factory'));
  box.dispatch({ type: 'projects', projects: [project('there-1', 'bob-api')] });
  const agentThere = fakeClaude(o.answer ?? (() => 'All good\n\nSeen from the factory.'));
  const shellThere = fakeShell();
  const there = new CoverHere({
    file: null,
    now,
    tickMs: 0,
    member: () => true,
    agents: () => ['claude'],
    has: () => has.v,
    place: () => 'lucebox',
    planUsed: () => plan.v,
    ...(o.packageMax ? { packageMax: o.packageMax } : {}),
    engine: (hooks) => new Sentinels({ store: sideStore(box), dir: null, selfId: () => 'p-box', claude: agentThere.claude, places: fakePlaces().places, shell: shellThere.shell, envFor: () => ({}), notify: () => undefined, now, tz: 'UTC', tickMs: 0, wakeSettleMs: 0, ...o.there, ...hooks }),
  });
  let cover: CoverHome | undefined;
  const tz = o.tz ?? 'UTC';
  const c = setup({ now, tz, reply: () => 'All good\n\nSeen from here.', held: (s) => cover?.held(s) ?? false, ...o.here });
  const view = (): FactoryView => ({ id: FACTORY, name: 'lucebox', online: link.up, you: { role: 'member', signIns: ['claude'] }, sentinels: { rev: '1' } }) as unknown as FactoryView;
  const sync = c.sentinels.syncPort();
  const home = new CoverHome({
    port: c.sentinels.coverPort(),
    file: o.file ?? null,
    now,
    beatMs: 0,
    tz: () => tz,
    factory: () => pref.v,
    setFactory: () => undefined,
    factories: () => [view()],
    joined: () => true,
    // Over the link everything is JSON, checked on arrival.
    call: async (_f, method, args) => {
      if (!link.up) throw new Error('No link');
      const raw = JSON.parse(JSON.stringify(args)) as unknown[];
      if (method === 'sentinel.coverTake') asked.push(raw[0] as string[]);
      if (method === 'sentinel.coverSay') said.push(CoverSay.parse(raw[0]) as unknown as CoverSayOf);
      const value = method === 'sentinel.coverSay' ? there.say(ME.id, ME.name, said.at(-1)!) : method === 'sentinel.coverTake' ? there.take(ME.id, raw[0] as string[]) : there.chunk(raw[0] as string, raw[1] as number);
      const answer = JSON.parse(JSON.stringify(value)) as unknown;
      return o.lies ? o.lies(method, answer) : answer;
    },
    computer: () => ({ id: 'a'.repeat(16), name: 'MacBook' }),
    projectRef: (id) => sync.projectRef(id),
    pick: () => ({ runtime: 'claude' }),
    notify: (e) => void c.notices.push(e),
  });
  cover = home;
  stops.push(() => (home.stop(), there.stop(), c.sentinels.stopAll()));
  const make = (draft: SentinelDraft): Sentinel => c.sentinels.pause(c.sentinels.create({ remember: 0, ...draft }).id, false);
  const runs = (id: string) => [...c.sentinels.runsOf(id)].reverse();
  const runsThere = (id: string) => (there.engine.get(id) ? there.engine.runsOf(id) : []);
  /** Each side looks at its clock, and what it started ends. */
  const tick = async (side: 'here' | 'there', t: number): Promise<void> => {
    clock.t = t;
    if (side === 'there') there.tick();
    else c.sentinels.tick();
    await settled();
  };
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
  };
  /** The computer wakes at `t` and hears from the factory once its network is up. */
  const back = async (t: number): Promise<void> => {
    clock.t = t;
    await home.beat();
    clock.t = t + 31_000;
    await home.beat();
    await settled();
  };
  /** The computer is on until `t`: it says so as it goes, and looks at its clock at the end. */
  const on = async (t: number): Promise<void> => {
    while (clock.t < t) {
      clock.t = Math.min(t, clock.t + 15_000);
      await home.beat();
    }
    await tick('here', t);
  };
  return { on, pref, plan, said, takes: asked, ...c, clock, link, has, box, there, home, make, runs, runsThere, tick, back, settled, agentThere, shellThere };
}

describe('the factory takes over, and gives back', () => {
  it('runs what is due while the computer sleeps; back home the run is its own, once, with a mark', async () => {
    const p = pair(at('02T08:00'));
    const s = p.make(look);
    await p.home.beat();
    // A copy there, in nobody's sight, that does nothing while the computer is on.
    expect(p.there.engine.get(s.id)).toMatchObject({ projectId: 'there-1', askedBy: { kind: 'member', id: ME.id } });
    expect(p.box.getState().sentinel.items).toEqual([]);

    await p.home.goodbye();
    await p.tick('there', at('02T09:00') + 20_000);
    await p.tick('there', at('03T09:00') + 20_000);
    expect(p.runsThere(s.id)).toHaveLength(2);

    // Awake: its own clock waits for the factory's word, then has nothing left to do.
    await p.tick('here', at('03T10:00'));
    expect(p.runs(s.id)).toEqual([]);
    await p.back(at('03T10:00'));
    await p.on(at('03T10:02'));
    expect(p.runs(s.id)).toMatchObject([
      { state: 'done', by: 'schedule', startedAt: at('02T09:00') + 20_000, on: { factory: 'lucebox' } },
      { state: 'done', startedAt: at('03T09:00') + 20_000, on: { factory: 'lucebox' } },
    ]);
    expect(p.sentinels.runGet(p.runs(s.id)[1]!.id).report).toContain('Seen from the factory.');
    // Said in its chat when it happened; told in one quiet line.
    const said = p.store.getState().log.filter((l) => l.type === 'chat' && l.channel === botChannel(s.id) && l.text?.includes('factory'));
    expect(said.map((l) => l.ts)).toEqual([at('02T09:00') + 20_000, at('03T09:00') + 20_000]);
    expect(p.notices).toMatchObject([{ quiet: true }]);
    // The factory has let go of them, and leaves the next one to the computer.
    expect(p.runsThere(s.id)).toEqual([]);
    await p.back(at('04T08:58'));
    await p.on(at('04T09:00') + 10_000);
    await p.tick('there', at('04T09:00') + 10_000);
    expect(p.runsThere(s.id)).toEqual([]);
    expect(p.runs(s.id)).toHaveLength(3);
    expect(p.runs(s.id)[2]!.on).toBeUndefined();
  });

  it('a sentinel that changes things goes over only when the computer gave it up, and waits for its word', async () => {
    const p = pair(at('02T08:00'));
    const s = p.make({ ...look, access: 'work' });
    const reads = p.make({ ...look, name: 'Reads' });
    await p.home.beat();
    // Silence may be the network: only what looks runs there.
    p.link.up = false;
    await p.tick('there', at('02T09:00') + 10_000);
    expect(p.runsThere(reads.id)).toHaveLength(1);
    expect(p.runsThere(s.id)).toEqual([]);

    p.link.up = true;
    await p.back(at('02T09:10'));
    await p.on(at('02T09:12'));
    expect(p.runs(s.id)).toHaveLength(1);
    await p.home.goodbye();
    await p.tick('there', at('03T09:00') + 10_000);
    expect(p.runsThere(s.id)).toHaveLength(1);
    // Awake with no way to the factory: what looks goes on after a moment, the other waits, however long.
    p.link.up = false;
    await p.tick('here', at('03T12:00'));
    expect(p.runs(reads.id)).toHaveLength(1);
    await p.on(at('03T12:03'));
    expect(p.runs(reads.id)).toHaveLength(2);
    expect(p.runs(s.id)).toHaveLength(1);
    expect(p.home.shown()).toMatchObject({ state: 'cant', why: expect.stringContaining('waits') });
    p.link.up = true;
    await p.on(at('03T12:06'));
    // Each slot once, whoever ran it: the one both sides looked at too.
    expect(p.runs(s.id).map((r) => r.trigger.slot)).toEqual([at('02T09:00'), at('03T09:00')]);
    expect(p.runs(reads.id).map((r) => r.trigger.slot)).toEqual([at('02T09:00'), at('03T09:00')]);
  });

  it('a run that lacks something there is no failure: the computer does that slot, and after two the factory leaves it', async () => {
    const shell = fakeShell(() => ({ exitCode: 127, output: 'sh: ffmpeg: command not found' }));
    const p = pair(at('02T08:00'), { there: { shell: shell.shell } });
    const s = p.make({ ...look, steps: [{ kind: 'script', name: 'Cut', command: 'ffmpeg -version', cwd: 'project', timeoutSec: 5 }] });
    await p.home.beat();
    await p.home.goodbye();
    for (const day of ['02', '03', '04']) await p.tick('there', at(`${day}T09:00`) + 10_000);
    expect(shell.ran).toHaveLength(2);
    expect(p.runsThere(s.id)).toEqual([]);
    p.has.v = 'ffmpeg is there now';
    await p.tick('there', at('04T09:01'));
    await p.tick('there', at('05T09:00') + 10_000);
    expect(shell.ran.length).toBeGreaterThan(2);

    await p.back(at('05T10:00'));
    expect(p.notices).toEqual([]);
    await p.on(at('05T10:01'));
    expect(p.runs(s.id)).toMatchObject([{ state: 'done', trigger: { slot: at('05T09:00') } }]);
    expect(p.sentinels.need(s.id).failures).toBe(0);
  });

  it('a real failure counts as one here, a merge waits for your yes here, and what it thought comes back too', async () => {
    const gh = (merged: number[]): SentinelGitHub => ({
      openPr: async () => ({ number: 7, url: 'https://github.com/x/y/pull/7' }),
      look: async () => ({ number: 7, url: '', state: 'OPEN', draft: false, conflicts: false, checks: 'passing', failed: [], count: 1, head: 'abc' }),
      review: async () => ({ verdict: 'ship', line: 'Fine', head: 'abc' }),
      merge: async (_w, pr) => (merged.push(pr.number), true),
    });
    const [mergedThere, mergedHere]: [number[], number[]] = [[], []];
    const p = pair(at('02T08:00'), { there: { github: gh(mergedThere), fetch: (async () => new Response('no', { status: 500 })) as typeof fetch }, here: { github: gh(mergedHere) }, answer: (a) => (a.prompt.includes('Think now') ? undefined : 'Fixed') });
    const ship = p.make({ ...look, name: 'Ships', access: 'ship', steps: [{ kind: 'claude', name: 'Fix', where: 'worktree', prompt: 'Fix it' }, { kind: 'pr' }, { kind: 'merge', require: { checks: true, approval: true }, method: 'squash' }] as never });
    const bad = p.make({ ...look, name: 'Fails', limits: { minutes: 5, pauseAfter: 1 }, steps: [{ kind: 'http', name: 'Ask', method: 'GET', url: 'https://example.com', headers: {}, timeoutSec: 5 }] });
    const thinks = p.make({ ...look, name: 'Thinks', trigger: { kind: 'manual' }, bot: { thinks: 'calm', initiative: 'suggest' } });
    p.sentinels.chats.setMind(thinks.id, { moments: [{ id: 'm1', why: 'See the release', setAt: 0, at: at('02T09:30') }, { id: 'm2', why: 'Next week', setAt: 0, at: at('09T09:00') }], thoughts: [] });
    await p.home.beat();
    await p.home.goodbye();
    await p.tick('there', at('02T09:00') + 10_000);
    await until(() => p.runsThere(ship.id)[0]?.state === 'needs-you');
    // It doesn't think on a plan that is nearly used up, nor on one it can't read.
    for (const used of [85, undefined]) {
      p.plan.v = used as number;
      await p.tick('there', at('02T09:30') + 1_000);
      expect(p.agentThere.asked.some((a) => a.prompt.includes('Think now'))).toBe(false);
    }
    p.plan.v = 20;
    await p.tick('there', at('02T09:31'));
    await until(() => p.agentThere.asked.some((a) => a.prompt.includes('Think now')));
    const thought = p.agentThere.asked.find((a) => a.prompt.includes('Think now'))!;
    const run = p.there.engine.forRun(thought.channel, 'p-box')!;
    expect(run).toMatchObject({ covered: true, access: 'look' });
    expect(run.starts).toBeUndefined();
    run.tools.decide!({ thought: 'The release is out.', decide: 'ask', say: 'Tell the team?', answers: ['Yes', 'No'] });
    thought.answer('ok');
    await p.settled();

    await p.back(at('02T12:00'));
    const waiting = p.runs(ship.id)[0]!;
    expect(waiting).toMatchObject({ state: 'needs-you', pr: { number: 7 }, on: { factory: 'lucebox' } });
    expect(p.runsThere(ship.id)).toEqual([]);
    await p.sentinels.decide(waiting.id, 'merge');
    expect([mergedThere, mergedHere]).toEqual([[], [7]]);
    expect(p.sentinels.need(bad.id)).toMatchObject({ paused: true, failures: 1 });
    const chat = p.store.getState().sentinel.chats!.chats.find((x) => x.sentinelId === thinks.id)!;
    expect(chat.ask).toMatchObject({ text: 'Tell the team?', thought: 'The release is out.' });
    expect(chat.mind!.moments.map((m) => m.id)).toEqual(['m2']);
    expect(chat.mind!.thoughts).toMatchObject([{ did: 'ask', words: 'The release is out.' }]);
  });

  it('a covered run changes no sentinel, board or task, and one of an event is handed to the computer when it left', async () => {
    const p = pair(at('02T08:00'), { answer: () => undefined });
    const s = p.make(look);
    await p.home.beat();
    await p.home.goodbye();
    await p.tick('there', at('02T09:00') + 10_000);
    const [asked] = p.agentThere.asked;
    const run = p.there.engine.forRun(asked!.channel, 'p-box')!;
    expect(run.covered).toBe(true);
    for (const change of [() => run.tools.create({ name: 'x', trigger: { kind: 'manual' }, steps: [] }), () => run.tools.update(s.id, { name: 'y' }), () => run.tools.resume(s.id), () => run.dashboard.create('Board')]) expect(change).toThrow(/own computer is off/);
    // The computer is back while it still goes: it ends there, and here nothing starts beside it.
    await p.back(at('02T09:05'));
    expect(p.home.shown()).toMatchObject({ state: 'covering' });
    await p.on(at('02T09:06'));
    expect(p.runs(s.id)).toEqual([]);
    asked!.answer('Done late');
    await p.settled();
    await p.on(at('02T09:07'));
    expect(p.runs(s.id)).toMatchObject([{ state: 'done', headline: 'Done late' }]);
  });
});

describe('what can go wrong between the two', () => {
  it('its 9:00 is that of the computer, wherever the factory is, and its runs per day count on both sides', async () => {
    // 9:00 in New York is 14:00 UTC, the factory's own zone.
    const p = pair(at('02T12:00'), { tz: 'America/New_York' });
    const s = p.make({ ...look, limits: { perDay: 1 } });
    await p.home.beat();
    await p.home.goodbye();
    await p.tick('there', at('02T13:00'));
    expect(p.runsThere(s.id)).toEqual([]);
    await p.tick('there', at('02T14:00') + 20_000);
    expect(p.runsThere(s.id)).toMatchObject([{ state: 'done', trigger: { slot: at('02T14:00') } }]);
    expect(p.there.engine.coverPort().env(undefined, s.id).TZ).toBe('America/New_York');
    await p.back(at('02T15:00'));
    await p.on(at('02T15:02'));
    expect(p.runs(s.id)).toHaveLength(1);
    // Today's one run is had, on either side.
    expect(p.sentinels.start(s.id, 'event').state).toBe('skipped');
    await p.home.beat();
    expect(p.said.flatMap((x) => x.put ?? []).at(-1)).toMatchObject({ tz: 'America/New_York', ran: { since: at('02T05:00'), n: 1 } });
    await p.home.goodbye();
    await p.tick('there', at('02T17:00'));
    expect(p.there.engine.start(s.id, 'event').headline).toContain('it ran 1 time today');
  });

  it('a record with a bad field, or with more runs than one message takes, never stops it', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-cover-'));
    stops.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'sentinel-cover.json');
    const took = Array.from({ length: COVER_ACK_MAX * 2 + 200 }, (_, i) => `run_${i}`);
    writeFileSync(file, JSON.stringify({ factory: FACTORY, known: 5, gaveAt: 'yesterday', since: 1, took: [...took, 7, 'x'.repeat(500), { a: 1 }], before: [{ factory: 3 }] }));
    const p = pair(at('02T08:00'), { file });
    const s = p.make(look);
    await p.home.beat();
    expect(p.said.every((x) => (x.took?.length ?? 0) <= COVER_ACK_MAX)).toBe(true);
    expect(new Set(p.said.flatMap((x) => x.took ?? []))).toEqual(new Set(took));
    expect((JSON.parse(readFileSync(file, 'utf8')) as { took: string[] }).took).toEqual([]);
    expect(p.there.engine.get(s.id)).toBeDefined();
    // Nothing of it reads: any of them may be there, so what changes something asks first.
    writeFileSync(file, '{"factory":');
    const q = pair(at('02T08:00'), { file });
    const work = q.make({ ...look, access: 'work' });
    q.link.up = false;
    await q.on(at('02T09:05'));
    expect([q.runs(work.id).length, q.home.shown()?.state]).toEqual([1, 'cant']);
  });

  it('runs come in packages that end before one that doesn’t fit; too big alone, it comes without the document and says so', async () => {
    // The link drops while the second one is on its way.
    let takes = 0;
    const p = pair(at('02T08:00'), {
      packageMax: 1_000,
      lies: (method, value) => {
        if (method === 'sentinel.coverTake' && ++takes === 2) throw new Error('No link');
        return value;
      },
    });
    const s = p.make(look);
    await p.home.beat();
    await p.home.goodbye();
    for (const [day, size] of [['02', 600], ['03', 700], ['04', 5_000]] as const) {
      await p.tick('there', at(`${day}T09:00`) + 10_000);
      p.there.engine.folders.writeDocument(p.runsThere(s.id)[0]!.id, 'page.html', 'x'.repeat(size));
    }
    const kept = p.runsThere(s.id).map((r) => r.id);
    await p.back(at('04T10:00'));
    expect(p.runs(s.id)).toHaveLength(1);
    await p.on(at('04T10:02'));
    expect(p.runs(s.id).map((r) => r.id).reverse()).toEqual(kept);
    // Each comes in its own package, and only what came is done with.
    const left = kept.slice(0, 2).reverse();
    expect(p.takes).toEqual([kept.slice().reverse(), left, left, kept.slice(0, 1)]);
    const size = (id: string): number | undefined => p.sentinels.folders.readDocument(id, 'page.html')?.byteLength;
    expect(p.runs(s.id).map((r) => size(r.id))).toEqual([600, 700, undefined]);
    expect(p.runs(s.id).map((r) => r.on?.without)).toEqual([undefined, undefined, ['page.html']]);
    expect(p.runs(s.id)[2]!.headline).toContain('too big to bring');
    expect(p.runsThere(s.id)).toEqual([]);
  });

  it('the factory speaks only of what it had, and of what can have happened there', async () => {
    const lie = { on: false, id: '' };
    const lies = (method: string, value: unknown): unknown => {
      if (!lie.on) return value;
      if (method === 'sentinel.coverSay') {
        const heard = value as { back: Array<Record<string, unknown>> };
        const left = [{ id: 'lf_1', by: 'you', why: 'x', at: at('02T09:30'), trigger: { kind: 'github', summary: 'made up' } }];
        const own = heard.back.map((b) => ({ ...b, slot: at('20T09:00') }));
        return { ...heard, back: [...own, { id: lie.id, slot: at('03T08:00'), runs: [], going: false, left }, { id: 7 }] };
      }
      if (method !== 'sentinel.coverChunk') return value;
      const pkg = JSON.parse(value as string) as { runs: Array<{ run: Record<string, unknown> }> };
      for (const r of pkg.runs) Object.assign(r.run, { channel: 'ws:chat-00000001', worktreeId: 'wt-mine', works: [{ projectId: 'api', worktreeId: 'wt-mine' }], team: true, tasks: ['BLG-1'], report: '/etc/passwd', startedAt: at('09T09:00') });
      return JSON.stringify(pkg);
    };
    const p = pair(at('02T08:00'), { lies });
    const s = p.make(look);
    // One that listens to this computer: the factory never had it.
    const own = p.make({ ...look, name: 'Listens', trigger: { kind: 'webhook' } });
    lie.id = own.id;
    await p.home.beat();
    await p.home.goodbye();
    await p.tick('there', at('02T09:00') + 10_000);
    lie.on = true;
    await p.back(at('02T10:00'));
    const run = p.runs(s.id)[0]!;
    expect(run).toMatchObject({ state: 'done', tasks: [], on: { factory: 'lucebox' } });
    expect(run.startedAt).toBeLessThanOrEqual(p.clock.t);
    for (const field of ['channel', 'worktreeId', 'works', 'team', 'report']) expect(run).not.toHaveProperty(field);
    expect(p.sentinels.need(own.id).lastScheduledAt).toBeLessThan(at('03T08:00'));
    expect(p.runs(own.id)).toEqual([]);
    // A slot still to come would keep it from ever running: it is not taken.
    expect(p.sentinels.need(s.id).lastScheduledAt).toBeLessThan(at('03T00:00'));
  });

  it('turned off while the factory may still run one that changes something: it waits here, Run Now aside', async () => {
    const p = pair(at('02T08:00'));
    const s = p.make({ ...look, access: 'work' });
    await p.home.beat();
    await p.home.goodbye();
    await p.tick('there', at('02T09:00') + 10_000);
    p.link.up = false;
    p.pref.v = '';
    await p.on(at('02T09:20'));
    expect(p.runs(s.id)).toEqual([]);
    expect(p.home.shown()).toMatchObject({ state: 'ending', ending: expect.stringContaining('1 whale') });
    expect(p.sentinels.start(s.id, 'you').state).toBe('running');
    await p.settled();
    // It answers: its run is taken, the copy is deleted, and nothing waits any more.
    p.link.up = true;
    await p.on(at('02T09:22'));
    expect(p.runs(s.id).map((r) => r.by).sort()).toEqual(['schedule', 'you']);
    expect(p.there.engine.list()).toEqual([]);
    expect(p.home.shown()).toBeUndefined();

    // One that never answers has let go by itself after its thirty days.
    const q = pair(at('02T08:00'));
    const w = q.make({ ...look, access: 'work' });
    await q.home.beat();
    await q.home.goodbye();
    q.link.up = false;
    q.pref.v = '';
    await q.home.beat();
    expect(q.home.held(w)).toBe(true);
    q.clock.t += 31 * 24 * 3_600_000;
    expect(q.home.held(w)).toBe(false);
  });

  it('where nobody can say yes, one that only looks is left for the computer at once; another goes on without', async () => {
    const p = pair(at('02T08:00'), { answer: () => undefined });
    const s = p.make(look);
    const works = p.make({ ...look, name: 'Works', access: 'work' });
    await p.home.beat();
    await p.home.goodbye();
    await p.tick('there', at('02T09:00') + 10_000);
    for (const a of p.agentThere.asked) p.there.engine.nobodyAllows(a.channel, 'Your agent wants to use Bash');
    await p.settled();
    expect([p.runsThere(s.id), p.runsThere(works.id).length]).toEqual([[], 1]);
    p.agentThere.asked.at(-1)!.answer('Done without it');
    await p.settled();
    await p.back(at('02T10:00'));
    await p.on(at('02T10:01'));
    expect(p.runs(s.id)).toMatchObject([{ state: 'done', trigger: { slot: at('02T09:00') } }]);
    expect(p.runs(s.id)[0]!.on).toBeUndefined();
    expect(p.runs(works.id)).toMatchObject([{ headline: 'Done without it', on: { factory: 'lucebox' } }]);
  });
});

describe('the rules', () => {
  const sentinel = (over: Partial<Sentinel>): Sentinel => ({ id: 'sn_1', name: 'One', icon: 'eye', trigger: daily, steps: [{ id: 'a', kind: 'script', name: 'S', command: 'make report', cwd: 'project', timeoutSec: 5 }], access: 'look', limits: { minutes: 5, pauseAfter: 3 }, notify: 'mac', paused: false, failures: 0, createdAt: 0, updatedAt: 0, ...over });
  const ctx = (items: Sentinel[]): CoverContext => ({ items, pick: () => ({ runtime: 'claude' }) });
  const step = (st: Record<string, unknown>): Step => ({ id: 'a', name: 'S', ...st }) as unknown as Step;

  it('what belongs to the computer stays, with why; the rest goes', () => {
    const stays = (over: Partial<Sentinel>): boolean => whatIsCovered(ctx([sentinel(over)])).waits.length === 1;
    for (const over of [
      { trigger: { kind: 'computer', what: 'wakes' } },
      { trigger: { kind: 'webhook' } },
      { trigger: { kind: 'beluga', what: 'task-done' } },
      { steps: [step({ kind: 'chat', to: 'me/ws:1', text: 'hi' })] },
      { steps: [step({ kind: 'message', to: 'dm:x', text: 'hi' })] },
      { steps: [step({ kind: 'measure', from: 'source', source: { kind: 'sqlite', path: 'app.db', query: 'select 1' }, metrics: [] })] },
      { steps: [step({ kind: 'script', command: 'cat ~/Notes/today.md', cwd: 'home', timeoutSec: 5 })] },
      { steps: [step({ kind: 'http', method: 'GET', url: 'http://localhost:3000/health', headers: {}, timeoutSec: 5 })] },
      { steps: [step({ kind: 'claude', where: 'mac', prompt: 'Look at {{tasks}}' })] },
      { steps: [step({ kind: 'claude', where: 'project', prompt: 'Look', runtime: 'local', model: 'qwen3' })] },
    ] as Array<Partial<Sentinel>>) expect([over, stays(over)]).toEqual([over, true]);
    for (const over of [{}, { trigger: { kind: 'github', what: 'issue-opened' } }, { steps: [step({ kind: 'claude', where: 'mac', prompt: 'Read the news', runtime: 'local', fallbacks: [{ runtime: 'claude' }] })] }] as Array<Partial<Sentinel>>) expect([over, stays(over)]).toEqual([over, false]);
    // Paused ones are nobody's business; what follows one that stays, stays.
    const parent = sentinel({ id: 'sn_p', name: 'Parent', trigger: { kind: 'webhook' } });
    const child = sentinel({ id: 'sn_c', trigger: { kind: 'after', sentinelId: 'sn_p', on: 'always' } });
    expect(whatIsCovered(ctx([parent, child, sentinel({ id: 'sn_x', paused: true })]))).toMatchObject({ goes: [], waits: [{ id: 'sn_p' }, { id: 'sn_c' }] });
  });

  it('only a lack of something is left for the computer', () => {
    const run = (why: string, more: Partial<Run> = {}): Run => ({ id: 'r', sentinelId: 'sn_1', by: 'schedule', trigger: { kind: 'schedule', summary: '' }, state: 'failed', startedAt: 0, headline: '', steps: [{ id: 'a', state: 'failed', why }], tasks: [], why, ...more });
    const s = sentinel({});
    for (const why of ['the project api isn’t on the Linux: add it here, or pick another one for this step', '$API_KEY isn’t set: add it in Settings › Environment', 'exit 127: sh: ffmpeg: command not found', 'exit 1: cat: notes.md: No such file or directory', 'exit 1: Error: Cannot find module \'pg\'', 'exit 4: To get started with GitHub CLI, please run:  gh auth login']) expect([why, missingThere(s, run(why)) !== undefined]).toEqual([why, true]);
    for (const why of ['exit 1: 3 tests failed', 'example.com answered 500', 'timed out', 'exit 2']) expect([why, missingThere(s, run(why))]).toEqual([why, undefined]);
    const noModel = (why: string): Run => run(`No model could run it. Your Claude: ${why}`, { steps: [{ id: 'a', state: 'failed', why, tried: [{ label: 'Your Claude', why }] }] });
    expect(missingThere(s, noModel('Your Claude sign-in is not signed in. Sign in again in Accounts, or pick another account.'))).toBeDefined();
    expect(missingThere(s, noModel('Your Claude sign-in is at its limit: it resets at 16:00.'))).toBeUndefined();
    // It posted something first: a second time here would post it twice.
    const posts = sentinel({ steps: [step({ id: 'p', kind: 'http', method: 'POST', url: 'https://x.y', headers: {}, timeoutSec: 5 }), step({ kind: 'script', command: 'x', cwd: 'home', timeoutSec: 5 })] });
    expect(missingThere(posts, run('exit 127', { steps: [{ id: 'p', state: 'done' }, { id: 'a', state: 'failed', why: 'exit 127' }] }))).toBeUndefined();
  });

  it('every computer that keeps it has to be gone', () => {
    const MIN = 60_000;
    const now = 1_000 * MIN;
    const quiet = { seen: now - 10 * MIN };
    const left = { seen: now - 10 * MIN, left: now - 10 * MIN };
    const here = { seen: now - MIN / 2 };
    expect(coversNow('look', [quiet], now, 0)).toBe(true);
    expect(coversNow('look', [quiet, here], now, 0)).toBe(false);
    // The factory itself was off till just now: that silence says nothing.
    expect(coversNow('look', [quiet], now, now - MIN)).toBe(false);
    expect(coversNow('ship', [quiet], now, 0)).toBe(false);
    expect(coversNow('ship', [left, quiet], now, 0)).toBe(false);
    expect(coversNow('ship', [left], now, now - MIN)).toBe(true);
    // Just awake, its silence is a goodbye: it holds back what changes something itself by then.
    expect(coversNow('ship', [{ ...quiet, leased: true }], now, 0)).toBe(true);
    expect(coversNow('ship', [{ ...here, leased: true }], now, 0)).toBe(false);
    const held = { access: 'ship', heard: true, gave: false, going: false, until: 0, now } as const;
    expect([waitsHere({ ...held, lapsed: false }), waitsHere({ ...held, lapsed: true }), waitsHere({ ...held, access: 'look', lapsed: true })]).toEqual([false, true, false]);
    expect(sameWork({ by: 'schedule', trigger: { kind: 'schedule', summary: 'a', slot: 5 }, startedAt: 6 }, { by: 'schedule', trigger: { kind: 'schedule', summary: 'b', slot: 5 }, startedAt: 90 })).toBe(true);
  });
});
