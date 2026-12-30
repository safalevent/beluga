import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { botChannel } from '../src/core/sentinel/bot.js';
import { coversNow, sameWork, waitsHere } from '../src/core/sentinel/cover.js';
import { COVER_ACK_MAX, CoverSay, type CoverSayOf } from '../src/core/sentinel/cover-model.js';
import { serverKey, toolBlocks } from '../src/core/sentinel/needs.js';
import type { Sentinel, SentinelDraft } from '../src/core/sentinel/model.js';
import { Sentinels, type SentinelsDeps } from '../src/core/sentinel/sentinels.js';
import { Store, initialState } from '../src/core/store.js';
import { CoverHere } from '../src/factory/cover-here.js';
import { CoverHome } from '../src/factory/cover-home.js';
import { sideStore } from '../src/factory/cover-store.js';
import type { FactoryView } from '../src/shared/factory.js';
import { type Asked, fakeClaude, fakePlaces, fakeShell, project, setup } from './sentinel-fakes.js';

/** A factory covers for a computer while it is off (BLG-1810, src/core/sentinel/cover.ts). */

const FACTORY = 'f'.repeat(64);
const ME = { id: 'p-member-0000000000', name: 'Kay' };
const at = (text: string): number => Date.parse(`2026-03-${text}:00Z`);
const daily = { kind: 'schedule', every: 'day', at: '09:00', missed: 'catch-up' } as const;
const look: SentinelDraft = { name: 'Morning look', projectId: 'api', trigger: daily, access: 'look', steps: [{ kind: 'claude', name: 'Look', where: 'project', prompt: 'What changed?' }] };

const stops: Array<() => void> = [];
afterEach(() => stops.splice(0).forEach((stop) => stop()));

/** A member's computer and the factory that covers for it: two engines, one clock, a link that can be cut. */
function pair(start: number, o: { readonly tz?: string; readonly file?: string; readonly packageMax?: number; /** What the factory answers, changed on its way. */ readonly lies?: (method: string, value: unknown) => unknown; readonly there?: Partial<SentinelsDeps>; readonly here?: Partial<SentinelsDeps>; readonly answer?: (a: Asked) => string | undefined; /** The factory comes before the computer. */ readonly first?: boolean; /** Its Beluga is older: it doesn't know this trigger. */ readonly unknown?: string } = {}) {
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
      if (method === 'sentinel.coverSay' && o.unknown && JSON.stringify(raw).includes(`"kind":"${o.unknown}"`)) throw new Error('Bad arguments for sentinel.coverSay: Invalid input');
      if (method === 'sentinel.coverTake') asked.push(raw[0] as string[]);
      if (method === 'sentinel.coverSay') said.push(CoverSay.parse(raw[0]) as unknown as CoverSayOf);
      const value = method === 'sentinel.coverSay' ? there.say(ME.id, ME.name, said.at(-1)!) : method === 'sentinel.coverTake' ? there.take(ME.id, raw[0] as string[]) : there.chunk(raw[0] as string, raw[1] as number);
      const answer = JSON.parse(JSON.stringify(value)) as unknown;
      return o.lies ? o.lies(method, answer) : answer;
    },
    computer: () => ({ id: 'a'.repeat(16), name: 'MacBook' }),
    projectRef: (id) => sync.projectRef(id),
    pick: () => ({ runtime: 'claude' }),
    factoryFirst: () => o.first === true,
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

  it('a factory with an older Beluga covers the ones it can read, and leaves the one it can’t', async () => {
    const p = pair(at('02T08:00'), { unknown: 'linear' });
    const s = p.make(look);
    const newer = p.make({ ...look, name: 'Assigned to me', trigger: { kind: 'linear', what: 'assigned' } });
    await p.home.beat();
    await p.home.beat();
    expect(p.there.engine.get(s.id)).toBeDefined();
    expect(p.there.engine.get(newer.id)).toBeUndefined();
  });

  it('its scripts and notes go along, and what it changed there comes back with the run', async () => {
    const dirs = [0, 1].map(() => mkdtempSync(path.join(os.tmpdir(), 'beluga-cover-files-')));
    stops.push(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
    const p = pair(Date.now(), { here: { filesHome: dirs[0]! }, there: { filesHome: dirs[1]! } });
    const s = p.make({ ...look, trigger: { kind: 'schedule', every: 'hours', hours: 1, missed: 'catch-up' } as never });
    const [mine, theirs] = [p.sentinels.whaleFiles, p.there.engine.whaleFiles];
    const text = (f: typeof mine, name: string): string | undefined => ((x) => x && Buffer.from(x.bytes).toString())(f.read(s.id, name));
    mine.write(s.id, 'work/told.json', Buffer.from('[1]'));
    await p.home.beat();
    expect(text(theirs, 'work/told.json')).toBe('[1]');
    await p.home.goodbye();
    theirs.write(s.id, 'work/told.json', Buffer.from('[1,2]'));
    theirs.write(s.id, 'brief.md', Buffer.from('# Brief'));
    await p.tick('there', p.clock.t + 65 * 60_000);
    expect(p.runsThere(s.id)).toHaveLength(1);
    await p.back(p.clock.t + 60_000);
    expect([text(mine, 'work/told.json'), text(mine, 'brief.md')]).toEqual(['[1,2]', '# Brief']);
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

describe('a factory that comes first runs them while the computer is on', () => {
  const work: SentinelDraft = { ...look, name: 'Fixer', access: 'work', steps: [{ kind: 'claude', name: 'Fix', where: 'worktree', prompt: 'Fix it' }] };

  it('each time runs once, there; what it did comes home, and one that changes something waits for its word when it falls silent', async () => {
    const p = pair(at('02T08:00'), { first: true });
    const [a, b] = [p.make(look), p.make(work)];
    await p.on(at('02T08:10'));
    expect(p.said.at(-1)!.gives).toEqual(expect.arrayContaining([a.id, b.id]));
    // Both clocks pass nine: only the factory's starts something.
    await p.tick('here', at('02T09:00') + 10_000);
    await p.tick('there', at('02T09:00') + 20_000);
    await p.on(at('02T09:10'));
    for (const s of [a, b]) expect(p.runs(s.id).map((r) => [r.trigger.slot, r.on?.factory])).toEqual([[at('02T09:00'), 'lucebox']]);

    // No link, and the factory is at work: only what looks runs here too.
    p.link.up = false;
    await p.on(at('03T09:01'));
    await p.settled();
    expect(p.runs(a.id)).toHaveLength(2);
    expect(p.runs(b.id)).toHaveLength(1);
  });

  it('an older factory runs none of them while the computer is on: they run here', async () => {
    const older = (method: string, value: unknown): unknown => (method === 'sentinel.coverSay' ? (({ gives: _g, ...rest }) => rest)(value as { gives?: unknown }) : value);
    const p = pair(at('02T08:00'), { first: true, lies: older });
    const s = p.make(work);
    await p.on(at('02T09:01'));
    await p.settled();
    expect(p.runs(s.id).map((r) => r.on)).toEqual([undefined]);
    expect(p.home.shown()?.older).toBe(true);
  });
});

describe('what a whale needs there', () => {
  const s = (prompt: string) => ({ id: 'sn_1', steps: [{ kind: 'claude' as const, id: 'a', name: 'A', where: 'mac' as const, prompt }] });
  const ran = (...used: string[]) => [{ state: 'done' as const, steps: [{ id: 'a', state: 'done' as const, used }] }];
  const row = (state: 'ready' | 'sign-in') => ({ id: 'tool-000000000000', name: 'slack', label: 'Slack', kind: 'web' as const, state });
  const there = (...mine: ReturnType<typeof row>[]) => ({ name: 'lucebox', agents: ['claude'], tools: { v: 1 as const, mine, factory: [] } });

  it('a tool its runs used keeps it here until it is signed in there; a guess from its words never does', () => {
    expect(toolBlocks(s('Post it'), { runs: ran('plugin_slack_slack') }, there(row('sign-in')))).toMatchObject([{ kind: 'tool', sure: true, fix: { do: 'tool', how: 'sign-in' } }]);
    expect(toolBlocks(s('Post it'), { runs: ran('plugin_slack_slack') }, there(row('ready')))).toEqual([]);
    // Said only in the prompt, or nobody knows what the factory has.
    expect(toolBlocks(s('Post it in Slack'), { runs: [], servers: ['plugin:slack:slack'] }, there()).map((b) => b.sure)).toEqual([false]);
    expect(toolBlocks(s('Post it'), { runs: ran('slack') }, { name: 'lucebox', agents: ['claude'] }).map((b) => b.sure)).toEqual([false]);
    // A connector of claude.ai comes with the account; your Chrome doesn't.
    expect(toolBlocks(s('Post it'), { runs: ran('claude_ai_Slack', 'claude-in-chrome') }, there()).map((b) => b.kind)).toEqual(['chrome']);
  });

  it('knows a server by any of its names', () => {
    for (const n of ['slack', 'plugin:slack:slack', 'plugin_slack_slack', 'plugin slack slack', 'claude.ai Slack', 'claude_ai_Slack', 'slack-mcp']) expect(serverKey(n)).toBe('slack');
  });
});

describe('what can go wrong between the two', () => {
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
});

describe('the rules', () => {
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
