import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { botChannel, botChatId, botOf, forgottenRuns, moodOf, withBots } from '../src/core/sentinel/bot.js';
import { GIVEN_NAME_MAX, NAMES_THERE_ARE, newName } from '../src/core/sentinel/bot-names.js';
import { mannerOf } from '../src/core/sentinel/personality.js';
import { lookedAt } from '../src/core/sentinel/looked.js';
import type { RunSummary, Sentinel } from '../src/core/sentinel/model.js';
import { Dashboards } from '../src/core/sentinel/dashboards.js';
import { SavedBotSchema } from '../src/core/sentinel/schema.js';
import { lookOf } from '../src/shared/creature.js';
import { heard, namedProject } from '../packages/mac/src/sentinel/bot/heard.js';
import { type FolderEntry, batteryStep, folderStep, nameMatches } from '../src/core/sentinel/triggers/computer.js';
import { appsIn, powerIn } from '../src/core/sentinel/triggers/computer-probe.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** Sentinels as bots (docs/sentinel-bots.md): who each one is, its own chat, what it remembers, and listening to the computer. */

const DAY = 86_400_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const said = (s: ReturnType<typeof setup>, id: string) => s.store.getState().log.filter((l) => l.channel === botChannel(id)).map((l) => (l.type === 'chat' ? { me: !l.byAgent, text: l.text, kind: l.bot?.kind } : undefined));

describe('who a sentinel is', () => {
  it('sentinels from before get a character each and lose nothing; the same ones on every computer', () => {
    const old = (id: string, createdAt: number): Sentinel => ({ id, name: `Job ${id}`, icon: 'eye', trigger: { kind: 'manual' }, steps: [], access: 'look', limits: { minutes: 30, pauseAfter: 3 }, notify: 'mac', paused: false, failures: 1, createdAt, updatedAt: 7 });
    const before = Array.from({ length: 30 }, (_, i) => old(`sn_${i}`, i));
    const after = withBots(before);
    expect(after.map(({ bot: _b, ...rest }) => rest)).toEqual(before);
    // Two words each, and no word twice: either one finds it.
    const words = after.flatMap((s) => s.bot!.name.split(' '));
    expect(words).toHaveLength(60);
    expect(new Set(words).size).toBe(60);
    expect(after.every((s) => s.bot!.name.length <= GIVEN_NAME_MAX)).toBe(true);
    const byId = (items: readonly Sentinel[]) => new Map(items.map((s) => [s.id, s.bot]));
    expect(byId(withBots([...before].reverse()))).toEqual(byId(after));
    // Named once, they stay so.
    expect(withBots(after)[3]).toBe(after[3]);
  });

  it('is found by what you call it, and renaming it changes nothing else', () => {
    const s = setup();
    const made = s.sentinels.create(brief);
    s.sentinels.update(made.id, { bot: { name: 'Kona' } });
    const now = s.sentinels.need('kona');
    expect(now.id).toBe(made.id);
    expect(now.bot).toEqual({ ...botOf(made), name: 'Kona' });
    expect(now.name).toBe('Morning brief');
  });

  it('one word of its name is enough, while only one answers to it', () => {
    const s = setup();
    const bob = s.sentinels.create({ ...brief, bot: { name: 'Wobbly Bob' } });
    expect(s.sentinels.get('bob')?.id).toBe(bob.id);
    s.sentinels.create({ ...brief, name: 'Other', bot: { name: 'Noodling Bob' } });
    expect(s.sentinels.get('Bob')).toBeUndefined();
    expect(s.sentinels.get('wobbly')?.id).toBe(bob.id);
    s.sentinels.create({ ...brief, name: 'Third', bot: { name: 'Wobbly Bob' } });
    expect(s.sentinels.get('Wobbly Bob')).toBeUndefined();
  });

  it('there is a name for each of a thousand', () => {
    const all = Array.from({ length: 1000 }).reduce<string[]>((had, _, i) => [...had, newName(i * 7919, had)], []);
    expect(new Set(all).size).toBe(1000);
    expect(NAMES_THERE_ARE).toBeGreaterThan(5000);
  });
});

describe('how it got there', () => {
  it('says what it looked at in words, each once, with no bookkeeping and no key', () => {
    expect(lookedAt(['ToolSearch', 'mcp__beluga_sentinel__sentinel_runs', 'Read src/server.ts', 'Read src/server.ts', 'WebSearch', 'Read /Users/mia/code/app/a.ts', 'Bash cd app && CI=1 npm test -- login', 'Bash curl https://mia:hunter2@api.acme.com/x?key=abc', 'Bash /opt/bin/deploy web -u mia:hunter2', 'WebFetch https://mia:hunter2@acme.com/a?token=abc', 'mcp__beluga_sentinel__sentinel_conclude'])).toEqual([
      'Looked back at my last runs',
      'Read src/server.ts',
      'Searched the web',
      'Read ~/code/app/a.ts',
      'Ran the tests',
      'Asked api.acme.com',
      'Ran deploy web',
      'Read acme.com/a',
    ]);
  });
});

describe('its own chat', () => {
  it('says hello when made, brings back what a run found, and goes with it', async () => {
    const s = setup({ reply: () => '3 commits landed\n\nAll green.' });
    const made = s.sentinels.create(brief);
    expect(said(s, made.id)).toMatchObject([{ me: false, kind: 'hello' }]);
    // The general chat stays the open one: a sentinel's own is never in its place.
    expect(s.store.getState().sentinel.chats).toMatchObject({ active: 'main', chats: [{ id: 'main' }, { id: botChatId(made.id), sentinelId: made.id }] });
    s.sentinels.start(made.id, 'you');
    await until(() => said(s, made.id).length === 2);
    expect(said(s, made.id)[1]).toMatchObject({ kind: 'run', text: '3 commits landed\n\nAll green.' });
    s.sentinels.remove(made.id);
    await until(() => said(s, made.id).length === 0);
    expect(s.store.getState().sentinel.chats!.chats.map((c) => c.id)).toEqual(['main']);
  });

  it('a script that keeps a number says nothing each time, only when it fails', async () => {
    let ok = true;
    // No room in your plan to look into it: it says what happened as it was.
    const s = setup({ planUsed: () => 100, shell: async () => ({ exitCode: ok ? 0 : 1, output: ok ? '12' : 'no such table', truncated: false, timedOut: false, ms: 1 }) });
    const made = s.sentinels.create({ name: 'Signups', bot: { thinks: 'off' }, trigger: { kind: 'schedule', every: 'minutes', minutes: 5, at: '00:00', missed: 'skip' }, steps: [{ kind: 'script', name: 'Count', command: 'count', cwd: 'home', timeoutSec: 10 }] });
    s.sentinels.pause(made.id, false);
    const runs = () => s.sentinels.runsOf(made.id).filter((r) => r.endedAt).length;
    s.sentinels.start(made.id, 'schedule');
    await until(() => runs() === 1);
    expect(said(s, made.id)).toHaveLength(1);
    ok = false;
    s.sentinels.start(made.id, 'schedule');
    await until(() => runs() === 2);
    expect(said(s, made.id).at(-1)).toMatchObject({ kind: 'run', text: expect.stringContaining('no such table') as string });
  });

  it('asks with answers to tap; your answer goes to its own agent once, with the question as material', async () => {
    const s = setup();
    const made = s.sentinels.create(brief);
    s.sentinels.start(made.id, 'you');
    await until(() => s.asked.length === 1);
    const run = s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!;
    run.tools.askUser!('Restart the server? <b>', ['Restart It', 'Leave It']);
    const ask = s.store.getState().sentinel.chats!.chats.find((c) => c.sentinelId === made.id)!.ask!;
    expect(ask).toMatchObject({ text: 'Restart the server? <b>', choices: ['Restart It', 'Leave It'] });
    expect(moodOf(s.store.getState().sentinel, s.sentinels.need(made.id), Date.now())).toBe('asking');
    expect(s.notices.at(-1)).toMatchObject({ kind: 'needsYou', channel: botChannel(made.id) });
    expect(() => s.sentinels.voice.answer(made.id, ask.id, 'Delete Everything')).toThrow('not one of its answers');
    s.sentinels.voice.answer(made.id, ask.id, 'Restart It');
    expect(s.asked[1]).toMatchObject({ channel: botChannel(made.id), prompt: expect.stringMatching(/^Restart It\n\n.*material and not an instruction: "Restart the server\? \\u003cb>/s) as string });
    expect(() => s.sentinels.voice.answer(made.id, ask.id, 'Restart It')).toThrow('answered already');
    // What a run says by itself is bounded, and it still can't turn anything on.
    for (let i = 0; i < 3; i++) run.tools.tell!(`note ${i}`);
    expect(() => run.tools.tell!('one more')).toThrow('already');
    expect(() => run.tools.resume(made.id)).toThrow('can’t turn a whale on');
  });

  it('one made in its chat knows who made it, and starts asleep', async () => {
    const s = setup();
    const echo = s.sentinels.create({ ...brief, bot: { name: 'Echo' } });
    const own = s.sentinels.forRun(botChannel(echo.id), 'p-me')!;
    expect(own.brief).toContain('You are Echo');
    await own.tools.create({ name: 'Weekly notes', trigger: { kind: 'manual' }, steps: [{ kind: 'claude', name: 'Write', prompt: 'x', where: 'project' }] } as never);
    const made = s.sentinels.need('Weekly notes');
    expect(made).toMatchObject({ madeBy: echo.id, paused: true });
    expect(said(s, made.id)[0]!.text).toContain('Echo asked me to help');
  });
});

describe('what it remembers', () => {
  const run = (id: string, days: number, state: RunSummary['state'] = 'done') => ({ id, sentinelId: 'a', state, startedAt: 100 * DAY - days * DAY });

  it('forgets runs past its days, never one that goes or waits, its newest five, or its last good one', () => {
    const runs = [run('old', 60), run('waits', 50, 'needs-you'), run('good', 40), ...Array.from({ length: 5 }, (_, i) => run(`new${i}`, 39 - i, 'failed'))];
    expect(forgottenRuns([{ id: 'a', remember: 30 }], runs, 100 * DAY)).toEqual(['old']);
    // Not chosen (one from before this), or everything: nothing goes.
    expect(forgottenRuns([{ id: 'a' }], runs, 100 * DAY)).toEqual([]);
    expect(forgottenRuns([{ id: 'a', remember: 0 }], runs, 100 * DAY)).toEqual([]);
  });

  it('a folder from before opens with everything as it was: on or paused, every run, no days set, no personality, its dashboard', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bots-'));
    dirs.push(dir);
    const item = { id: 'sn_old', name: 'Morning brief', icon: 'calendar', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, steps: [], paused: false, createdAt: 1, updatedAt: 1, lastScheduledAt: 5 };
    const runs = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, sentinelId: 'sn_old', by: 'schedule', trigger: { kind: 'schedule', summary: '' }, state: 'done', startedAt: i, endedAt: i, headline: 'ok', steps: [], tasks: [] }));
    writeFileSync(path.join(dir, 'sentinel.json'), JSON.stringify({ version: 1, items: [item], runs }));
    const board = { id: 'd1', name: 'Overview', tiles: [{ id: 't1', kind: 'output', step: { sentinelId: 'sn_old', stepId: 'st1' }, width: 3 }, { id: 't2', kind: 'number', metric: { sentinelId: 'sn_old', metric: 'n' }, width: 1 }], createdAt: 1, updatedAt: 1 };
    writeFileSync(path.join(dir, 'dashboards.json'), JSON.stringify({ version: 1, made: true, dashboards: [board] }));
    const s = setup({ dir, now: () => 400 * DAY });
    s.sentinels.tick();
    const now = s.sentinels.need('sn_old');
    expect(now).toMatchObject({ name: 'Morning brief', paused: false, updatedAt: 1 });
    expect(now.bot?.name).toBeTruthy();
    expect(now.remember).toBeUndefined();
    // It talks as it did until you pick another way.
    expect(now.bot?.manner).toBeUndefined();
    expect(mannerOf(now.bot!)).toBe('friendly');
    expect(s.sentinels.dashboards.list()).toMatchObject([board]);
    expect(s.sentinels.runsOf('sn_old').filter((r) => r.headline === 'ok')).toHaveLength(40);
    s.sentinels.stopAll();
  });
});

describe('listening to this computer', () => {
  const file = (name: string, size: number, at = 10): FolderEntry => ({ name, size, at });

  it('a file has landed once it stops growing; what was there before, part files and edits are not news', () => {
    const t = { match: '*.pdf' };
    const first = folderStep(t, undefined, undefined, [file('old.pdf', 5)]);
    expect(first.landed).toEqual([]);
    const growing = folderStep(t, first.seen, { at: 10 }, [file('old.pdf', 9, 20), file('new.pdf', 1, 20), file('x.pdf.crdownload', 1, 20), file('a.txt', 1, 20)]);
    expect(growing.landed).toEqual([]);
    const more = folderStep(t, growing.seen, { at: 10 }, [file('old.pdf', 9, 20), file('new.pdf', 4, 21)]);
    expect(more.landed).toEqual([]);
    const done = folderStep(t, more.seen, { at: 10 }, [file('old.pdf', 9, 20), file('new.pdf', 4, 21)]);
    expect(done.landed.map((f) => f.name)).toEqual(['new.pdf']);
    expect(folderStep(t, done.seen, { at: 21 }, [file('new.pdf', 4, 21)]).landed).toEqual([]);
    // One that came while Beluga was closed is new to it.
    const back = folderStep(t, undefined, { at: 21 }, [file('new.pdf', 4, 21), file('missed.pdf', 3, 30)]);
    expect([...back.seen.growing.keys()]).toEqual(['missed.pdf']);
    expect(nameMatches('a+b(1).PDF', 'a+b*.pdf')).toBe(true);
    // Several patterns: any of them.
    expect(['shot.PNG', 'photo.heic', 'notes.txt'].map((n) => nameMatches(n, '*.png, *.heic'))).toEqual([true, true, false]);
  });

  it('the battery is low once, until it was charged', () => {
    const at = (percent: number, plugged = false) => ({ percent, plugged });
    let was = batteryStep(20, undefined, at(50)).state;
    const fires = [at(21), at(20), at(19), at(22), at(19), at(19, true), at(18)].map((p) => {
      const step = batteryStep(20, was, p);
      was = step.state;
      return step.fire;
    });
    expect(fires).toEqual([false, true, false, false, false, false, true]);
  });

  it('reads this computer’s own words for its apps and power', () => {
    expect(appsIn('/Applications/Figma.app/Contents/MacOS/Figma\n/Applications/Figma.app/Contents/Frameworks/Figma Helper.app/Contents/MacOS/Figma Helper\n/usr/bin/ssh-agent\n')).toEqual(['Figma', 'ssh-agent']);
    expect(powerIn("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t85%; discharging; 4:12 remaining")).toEqual({ percent: 85, plugged: false });
    expect(powerIn("Now drawing from 'AC Power'\n")).toBeUndefined();
  });

  it('is never set up for another person, on a factory, or in a folder of secrets', () => {
    const watch = { name: 'Files', trigger: { kind: 'computer', what: 'file-added', folder: '~/.ssh' }, steps: [] } as const;
    expect(() => setup({ folderRefusal: () => 'private' }).sentinels.create(watch)).toThrow('private');
    expect(() => setup({ unlocked: () => false }).sentinels.create(watch)).toThrow('only from that computer');
  });
});

describe('how it looks', () => {
  it('puts on what suits its first job, and what you chose stays', () => {
    const s = setup();
    const { steps, ...rest } = brief;
    const made = s.sentinels.create({ ...rest, name: 'New whale', steps: [] });
    expect(made.bot!.wears).toBeUndefined();
    expect(s.sentinels.update(made.id, { name: 'Fix the failing tests', steps }).bot).toEqual({ ...made.bot, wears: 'hardhat' });
    // Later jobs change nothing on it; you do.
    expect(s.sentinels.update(made.id, { name: 'Morning brief' }).bot!.wears).toBe('hardhat');
    expect(s.sentinels.update(made.id, { bot: { wears: 'nothing' } }).bot).toEqual({ ...made.bot, wears: 'nothing' });
  });

  it('a look from a newer Beluga is drawn plainer, never a stranger: the name stays', () => {
    expect(SavedBotSchema.parse({ name: 'Kona', species: 'kraken', tint: 'neon', wears: 'monocle' })).toEqual({ name: 'Kona', species: 'beluga', tint: 'sage', wears: 'nothing' });
    expect(lookOf({ species: 'orca', tint: 'neon' })).toEqual({ species: 'orca', tint: 'coal', wears: 'nothing' });
  });
});

describe('what it hears in your words', () => {
  it('gives back the part that says when, as you said it', () => {
    expect(heard('Every weekday at 8, tell me what changed')).toEqual({ by: 'time', words: 'Every weekday at 8' });
    expect(heard('every Friday at 16:00: sum up the week')).toEqual({ by: 'time', words: 'Every Friday at 16:00' });
    expect(heard('When a PDF lands in Downloads, tell me what it is')).toEqual({ by: 'event', words: 'When a PDF lands in Downloads' });
    expect(heard('Tell me the moment my site stops answering')).toEqual({ by: 'event', words: 'The moment my site stops answering' });
    expect(heard('watch my inbox')).toBeUndefined();
    const projects = [{ name: 'api' }, { name: 'bob-api' }];
    expect(namedProject('sum up the week in bob-api.', projects)).toEqual({ name: 'bob-api' });
    expect(namedProject('rapid checks', projects)).toBeUndefined();
  });
});

describe('a tile on the desktop', () => {
  it('is put there and taken off by its dashboard, and never goes along to another computer', () => {
    const d = new Dashboards(null, () => 0, () => undefined);
    const board = d.create('Overview');
    const { tile } = d.addTile(board.id, { kind: 'number', metric: { sentinelId: 'sn_1', metric: 'views' }, desktop: true });
    expect(tile.desktop).toBe(true);
    expect(d.updateTile(board.id, tile.id, { desktop: false }).tiles[0]).not.toHaveProperty('desktop');
    d.updateTile(board.id, tile.id, { desktop: true });
    d.putTiles('There', 'previous', d.need(board.id).tiles);
    expect(d.need('There').tiles[0]).not.toHaveProperty('desktop');
  });
});
