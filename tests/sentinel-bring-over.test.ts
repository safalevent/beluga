import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type BringPort, bringOver } from '../src/core/sentinel/bring-over/make.js';
import { lookIn } from '../src/core/sentinel/bring-over/read.js';
import { mapSchedule } from '../src/core/sentinel/bring-over/schedule.js';
import type { Sentinel, SentinelDraft } from '../src/core/sentinel/model.js';

/** A bot of another app brought over: what is never read, and schedules that come out the same or not at all. */

const now = Date.parse('2026-12-30T12:00:00Z');
const w = { now, zone: 'Europe/Berlin' };
const KEY = `sk-ant-${'a1b2c3d4'.repeat(4)}`;
let root: string;
const put = (name: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), text);
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bring-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('what is read of a folder', () => {
  beforeEach(() => {
    put('home/openclaw.json', '{"token":"LEAK-config"}');
    put('home/.env', 'A=LEAK-env');
    put('home/state/openclaw.sqlite', 'LEAK-state');
    put('home/cron/jobs.json', JSON.stringify({ version: 1, jobs: [{ id: 'a', name: 'Brief', enabled: true, schedule: { kind: 'cron', expr: '0 7 * * 1-5' }, payload: { kind: 'agentTurn', message: 'Write the brief {{tasks}}' } }, { id: 'b', agentId: 'gone', name: 'Not theirs', schedule: { kind: 'cron', expr: '0 7 * * *' }, payload: { kind: 'agentTurn', message: 'x' } }] }));
    put('home/workspace/AGENTS.md', `Use ${KEY} and $NOTION_API_KEY.`);
    put('home/workspace/IDENTITY.md', '- **Name:** Pip\n- **Vibe:** calm\n');
    put('home/workspace/USER.md', '# About\n- Prefer short answers\n- **Name:**\n');
    put('home/workspace/MEMORY.md', 'The site is example.com');
    put('home/workspace/memory/api-tokens.md', 'LEAK-named');
    put('home/workspace/skills/mail/SKILL.md', 'How to mail');
    put('home/workspace/skills/mail/run.sh', 'LEAK-program');
    put('outside/SOUL.md', 'LEAK-outside');
    put('outside/day.md', 'LEAK-outside');
  });

  it('never has a secret, a program or what a link leads to', async () => {
    let links = true;
    try {
      symlinkSync(path.join(root, 'outside/SOUL.md'), path.join(root, 'home/workspace/SOUL.md'));
      symlinkSync(path.join(root, 'outside'), path.join(root, 'home/workspace-linked'), 'dir');
      symlinkSync(path.join(root, 'outside'), path.join(root, 'home/workspace/memories'), 'dir');
    } catch {
      // Windows without the right to make links.
      links = false;
    }
    const seen = await lookIn(path.join(root, 'home'), w);
    const text = JSON.stringify(seen);
    expect(text).not.toContain('LEAK');
    expect(text).not.toContain(KEY);
    expect(seen.app).toBe('openclaw');
    expect(seen.bots).toHaveLength(1);
    expect(seen.bots[0]).toMatchObject({ name: 'Pip', keys: 1, facts: ['Prefer short answers'], variables: ['NOTION_API_KEY'], times: [{ name: 'Brief' }] });
    // Said, not silently dropped.
    const left = JSON.stringify([seen.left, seen.bots[0]!.left]);
    for (const said of ['openclaw.json', 'api-tokens.md', 'Not theirs', ...(links ? ['SOUL.md', 'workspace-linked'] : [])]) expect(left).toContain(said);
  });

  it('makes only what was seen, able to look and nothing more', async () => {
    const dir = path.join(root, 'home');
    const seen = await lookIn(dir, w);
    const drafts: SentinelDraft[] = [];
    const learned: string[][] = [];
    const port: BringPort = {
      create: (d) => (drafts.push(d), { id: 'sn_1', name: d.name } as Sentinel),
      say: () => undefined,
      learn: (_id, l) => void learned.push([...l]),
      write: () => true,
      variables: () => [],
      room: () => 5,
    };
    const pick = [{ id: 'workspace', times: ['a'], facts: ['Something nobody saw'] }];
    await bringOver(port, dir, seen.version, pick);
    expect(drafts).toMatchObject([{ access: 'look', trigger: { every: 'week', at: '07:00', days: [1, 2, 3, 4, 5] }, bot: { name: 'Pip', manner: 'calm' } }]);
    expect(JSON.stringify(drafts)).not.toContain('{{');
    expect(learned).toEqual([]);
    put('home/workspace/AGENTS.md', 'Something else');
    await expect(bringOver(port, dir, seen.version, pick)).rejects.toThrow('changed');
    expect(drafts).toHaveLength(1);
  });
});

describe('schedules', () => {
  it.each([
    [{ kind: 'cron', expr: '*/15 * * * *' }, { every: 'minutes', minutes: 15 }],
    [{ kind: 'cron', expr: '30 */6 * * *' }, { every: 'hours', hours: 6, at: '00:30' }],
    [{ kind: 'cron', expr: '5 9 * * MON,wed,7' }, { every: 'week', at: '09:05', days: [0, 1, 3] }],
    [{ kind: 'cron', expr: '0 8 1 * *' }, { every: 'month', at: '08:00', day: 1 }],
    [{ kind: 'cron', expr: '0 9,17 ? * *' }, { every: 'cron', cron: '0 9,17 * * *' }],
    [{ kind: 'every', everyMs: 7_200_000 }, { every: 'hours', hours: 2 }],
    [{ kind: 'interval', minutes: 30 }, { every: 'minutes', minutes: 30 }],
    ['every 2h', { every: 'hours', hours: 2 }],
    [{ kind: 'at', at: '2026-12-31T09:00:00' }, { kind: 'once', at: '2026-12-31T09:00:00.000Z' }],
  ])('%j comes out the same', (schedule, trigger) => {
    expect(mapSchedule(schedule, { ...w, bareIsUtc: true })).toMatchObject({ trigger });
  });

  it.each([
    // It never comes.
    [{ kind: 'cron', expr: '0 8 31 2 *' }],
    [{ kind: 'cron', expr: '0 9 * * *', tz: 'America/New_York' }],
    [{ kind: 'every', everyMs: 86_400_000 }],
    [{ kind: 'at', at: '2026-01-01T09:00:00Z' }],
    [{ kind: 'stream', command: ['tail'] }],
  ])('%j is said not to be taken', (schedule) => {
    const got = mapSchedule(schedule, w);
    expect(got).not.toHaveProperty('trigger');
    expect(got).toHaveProperty('why');
  });
});
