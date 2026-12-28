import { describe, expect, it } from 'vitest';
import { SENTINEL_TOOL_NAMES, createSentinelToolDefs } from '../src/agent/sentinel-tools.js';
import { decideTool } from '../src/agent/policy.js';
import { API } from '../src/ipc/api.js';
import { PHONE } from '../src/companion/coverage.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** Claude's beluga_sentinel tools, the API's sentinel.* methods, and the recipes. */

type Handler = (a: unknown, e: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
const call = (defs: ReturnType<typeof createSentinelToolDefs>, name: string, args: unknown) => (defs.find((d) => d.name === name)!.handler as Handler)(args, {});

/** What only a run has, a thought (conclude), and one that thinks by itself (think_again). */
const ONLY_IN_A_RUN = /sentinel_(stop|tell_user|ask_user)$/;
const ANYWHERE = SENTINEL_TOOL_NAMES.filter((n) => !ONLY_IN_A_RUN.test(n) && !/sentinel_(conclude|think_again)$/.test(n));

describe('beluga_sentinel', () => {
  it('your own runs get the tools, never asking; sentinel_stop only inside a run', async () => {
    const s = setup();
    const outside = createSentinelToolDefs(s.sentinels.forRun('ws:else', 'p-me')!.tools);
    expect(outside.map((d) => `mcp__beluga_sentinel__${d.name}`)).toEqual(ANYWHERE);
    // Every sentinel tool just runs, deleting one or its runs too.
    for (const name of SENTINEL_TOOL_NAMES) expect(decideTool(name, {}, { cwd: '/tmp', roots: [], autoEdit: false })).toBe('allow');
    // A friend's runs get nothing.
    expect(s.sentinels.forRun('ws:else', 'p-friend')).toBeUndefined();

    const run = s.sentinels.start(s.sentinels.create(brief).id, 'you');
    await until(() => s.asked.length === 1);
    const inside = createSentinelToolDefs(s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!.tools);
    expect(inside.map((d) => `mcp__beluga_sentinel__${d.name}`)).toEqual([...SENTINEL_TOOL_NAMES.filter((n) => ONLY_IN_A_RUN.test(n)), 'mcp__beluga_sentinel__sentinel_think_again', ...ANYWHERE]);
    // A sentinel run never turns one on, nor runs a paused one: what it read could steer it.
    const other = s.sentinels.create({ ...brief, name: 'Other' });
    expect(await call(inside, 'sentinel_resume', { id: other.id })).toMatchObject({ isError: true });
    expect(await call(inside, 'sentinel_run', { id: other.id })).toMatchObject({ isError: true });
    expect(s.sentinels.need(other.id).paused).toBe(true);
    expect((await call(inside, 'sentinel_stop', { reason: 'nothing new' })).content[0]!.text).toMatch(/^Noted/);
    s.asked[0]!.answer('Nothing new.');
    await until(() => s.sentinels.runGet(run.id).run.state === 'skipped');
  });
});

describe('the sentinel.* API', () => {
  it('the phone may run, pause, put a change back, read runs, list a chat’s schedules, decide, and answer a friend; the rest is the Mac’s', () => {
    const methods = Object.keys(API).filter((m) => m.startsWith('sentinel.'));
    expect(methods.filter((m) => PHONE[m as keyof typeof PHONE] === 'phone').sort()).toEqual(['sentinel.answer', 'sentinel.dataList', 'sentinel.decide', 'sentinel.document', 'sentinel.documentOpen', 'sentinel.fileOpen', 'sentinel.forChat', 'sentinel.metricRead', 'sentinel.pause', 'sentinel.putBack', 'sentinel.run', 'sentinel.runFileOpen', 'sentinel.runGet', 'sentinel.runRow', 'sentinel.runs', 'sentinel.shareAnswer', 'sentinel.shareSend', 'sentinel.shareUse', 'sentinel.signStorage', 'sentinel.storageOpen']);
  });
});
