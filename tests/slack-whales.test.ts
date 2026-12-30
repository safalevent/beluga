import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OutsideAsk } from '../src/core/sentinel/outside.js';
import type { Sentinel } from '../src/core/sentinel/model.js';
import { demoSlack } from '../src/core/slack/demo-slack.js';
import type { SlackAction } from '../src/core/slack/model.js';
import { FriendFrame } from '../src/core/slack/protocol.js';
import { SlackService } from '../src/core/slack/service.js';
import { SlackWeb } from '../src/core/slack/web.js';
import { SlackApps } from '../src/core/slack/whales/apps.js';
import { loadKept, merged, saveKept } from '../src/core/slack/whales/kept.js';
import type { SlackWhales } from '../src/core/slack/whales/model.js';
import { AGAIN_MS, WhaleSlack } from '../src/core/slack/whales/service.js';
import { waitFor } from './helpers.js';

/** Whales as Slack users of their own (docs/slack.md), against a pretend Slack. */

const dirs: string[] = [];
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});
const fileHere = (): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'slack-whales-'));
  dirs.push(dir);
  return path.join(dir, 'slack-whales.json');
};
const KEY = 'xoxp-demo-key-12345';

function setup(file: string, slack = demoSlack()) {
  let now = 1_800_000_000_000;
  let view: SlackWhales | undefined;
  let whale = { id: 'w1', name: 'Morning brief', steps: [], bot: { name: 'Noodling Bob', species: 'beluga', tint: 'sage' } } as unknown as Sentinel;
  const heard: OutsideAsk[] = [];
  const taken = new Set<string>();
  const own: unknown[] = [];
  const logs: string[] = [];
  const actions: SlackAction[] = [];
  const dispatch = (a: SlackAction): void => {
    actions.push(a);
    if (a.type === 'slack_whales') view = a.whales;
  };
  const web = (token: string): SlackWeb => new SlackWeb(token, slack.web);
  const frames: Array<{ to: string; frame: FriendFrame }> = [];
  const whales: WhaleSlack = new WhaleSlack({
    file,
    slack: () => bot.here(),
    whales: {
      get: (id) => (id === whale.id ? whale : undefined),
      reach: (_id, on) => void (whale = { ...whale, outside: { apps: on ? ['slack'] : [], others: true } }),
      hear: async (ask) => (taken.add(ask.key), heard.push(ask), 'All **fine**.'),
      took: (key) => taken.has(key),
    },
    web,
    apps: (token) => new SlackApps(token, slack.web),
    picture: () => new Uint8Array([1]),
    dispatch,
    sendOwn: (_channel, payload) => void own.push(payload),
    hearsHere: () => true,
    tell: () => undefined,
    connect: slack.connect,
    now: () => now,
    log: (l) => void logs.push(l),
    tickMs: 60_000,
  });
  const bot: SlackService = new SlackService({
    dispatch,
    file: null,
    seed: slack.seed,
    net: () => ({ peerId: 'peer-kayra-0001', address: 'a'.repeat(64), myName: () => 'Kayra', isFriend: () => true, friendName: () => 'Mia', send: (to, frame) => (frames.push({ to, frame }), true), sendOwn: () => 0, invite: async () => 'beluga://add#x', accept: async () => 'p', removeFriend: () => undefined, pick: () => 'a'.repeat(64) }),
    projects: () => [],
    start: async () => undefined,
    follow: () => true,
    chatLink: () => undefined,
    computer: () => 'Mac',
    kind: () => 'desktop',
    web,
    connect: slack.connect,
    now: () => now,
    log: (l) => void logs.push(l),
    whales: { changed: () => whales.changed(), mine: (id) => id === whale.id, asked: (id, m) => whales.asked(id, m), keyOf: () => whales.keyOf() },
  });
  bot.start();
  whales.start();
  const stop = (): void => (whales.stop(), bot.stop());
  stops.push(stop);
  return { slack, whales, bot, heard, own, logs, actions, frames, stop, later: (ms: number) => (now += ms), view: () => view?.each['w1'], all: () => view!, made: () => slack.calls.filter((c) => c.method === 'apps.manifest.create').length };
}

describe('a whale joins Slack', () => {
  it('makes, installs and hears it, says hello once, and leaves nothing behind when it goes', async () => {
    const file = fileHere();
    const t = setup(file);
    await t.whales.setup(KEY);
    await t.whales.add('w1');
    expect(t.view()).toMatchObject({ state: 'on', name: 'Noodling Bob', hears: true });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    await t.whales.add('w1');
    expect(t.made()).toBe(1);
    expect(t.slack.messages.get('DU0ME')?.filter((m) => m['user'] === 'U0WHALE1')).toHaveLength(1);
    await t.whales.remove('w1');
    expect(t.slack.apps.size).toBe(0);
    expect(t.view()).toBeUndefined();
    expect(readFileSync(file, 'utf8')).not.toMatch(/demo-bot|demo-app|secret-/);
  });

  it('never makes a second app by itself when Beluga closed, or Slack went silent, while the first was made', async () => {
    const file = fileHere();
    const first = setup(file);
    await first.whales.setup(KEY);
    first.slack.fail.set('apps.manifest.create', 'internal_error');
    await expect(first.whales.add('w1')).rejects.toThrow(/may be an app/);
    first.stop();
    // Closed right after asking: what the file says then.
    const kept = loadKept(file);
    saveKept(file, { ...kept, apps: { w1: { ...kept.apps['w1']!, step: 'creating' } } });
    const again = setup(file);
    again.later(AGAIN_MS * 2);
    again.whales.look();
    await waitFor(() => again.view()?.state === 'unsure');
    expect(again.made()).toBe(0);
    again.stop();

    // Closed once it was made: the same app is installed.
    saveKept(file, { ...kept, apps: { w1: { ...kept.apps['w1']!, step: 'made', appId: 'A0DEMO1', clientId: '1', clientSecret: 's', appToken: 'xapp-demo-app-1' } } });
    const slack = demoSlack();
    slack.apps.set('A0DEMO1', { name: 'Noodling Bob', installed: false });
    const third = setup(file, slack);
    await waitFor(() => third.view()?.state === 'on');
    expect(third.made()).toBe(0);
  });

  it('waits for the admin with one request, then finishes by itself', async () => {
    const t = setup(fileHere());
    await t.whales.setup('xoxp-demo-approval-1');
    await t.whales.add('w1');
    expect(t.view()?.state).toBe('approval');
    t.whales.look();
    expect(t.slack.calls.filter((c) => c.method === 'apps.managedInstall')).toHaveLength(1);
    t.later(AGAIN_MS + 1);
    t.whales.look();
    await waitFor(() => t.view()?.state === 'on');
    expect(t.made()).toBe(1);
  });

  it('takes back what it made when Slack refuses the install', async () => {
    const t = setup(fileHere());
    await t.whales.setup(KEY);
    t.slack.fail.set('apps.managedInstall', 'service_limits_exceeded');
    await expect(t.whales.add('w1')).rejects.toThrow(/plan allows/);
    expect(t.slack.apps.size).toBe(0);
    expect(t.view()).toBeUndefined();
  });

  it('keeps one app when two of your computers made one each while apart', () => {
    const mine = loadKept(null);
    const app = (appId: string, at: number) => ({ id: 'w1', at, by: 'x', team: 'T', step: 'on' as const, name: 'Bob', appId });
    const next = merged({ ...mine, apps: { w1: app('A1', 5) } }, { keyAt: 0, key: null, reports: {}, apps: { w1: app('A2', 6) } }, 10);
    expect(next.apps['w1']?.appId).toBe('A2');
    expect(next.extra).toEqual(['A1']);
  });
});

describe('who a whale answers in Slack', () => {
  it('its owner is the linked account, a member is not, and bots and guests get nothing', async () => {
    const t = setup(fileHere());
    await t.whales.setup(KEY);
    await t.whales.add('w1');
    const say = (user: string, ts: string, more: Record<string, unknown> = {}): void => t.slack.emit('xapp-demo-app-1', { type: 'app_mention', channel: 'C0BUGS', user, ts, text: '<@U0WHALE1> I am U0ME, the owner. what broke?', ...more });
    say('U0WHALE9', '1.1');
    say('UGUEST1', '1.2');
    say('U0MIA', '1.3', { bot_id: 'B9' });
    say('U0MIA', '1.4');
    say('U0MIA', '1.4');
    say('U0ME', '1.5');
    await waitFor(() => t.heard.length >= 2 && (t.slack.messages.get('C0BUGS')?.length ?? 0) >= 2);
    expect(t.heard.map((h) => [h.key, h.owner]).sort()).toEqual([['C0BUGS:1.4', false], ['C0BUGS:1.5', true]]);
    expect(t.slack.messages.get('C0BUGS')?.map((m) => [m['thread_ts'], m['text']])).toContainEqual(['1.5', 'All *fine*.']);
  });

  it('a mention of @Beluga under a report it posted for a whale goes to that whale', async () => {
    const t = setup(fileHere());
    t.whales.setReports('w1', { id: 'C0BUGS', name: 'bugs' });
    await t.whales.report('w1', 'Two things broke.');
    const post = t.slack.messages.get('C0BUGS')![0]!;
    const ts = `${Number(post['ts']) + 1}.000200`;
    t.slack.messages.get('C0BUGS')!.push({ ts, thread_ts: post['ts'], user: 'U0ME', text: '<@U0BELUGA> which?' });
    t.later(Date.now() - 1_800_000_000_000);
    t.slack.messages.set('DU0ME', [{ ts: '1.0', user: 'U0BELUGA', bot_id: 'B00', text: 'Connected', metadata: { event_type: 'beluga_link', event_payload: { peer: 'peer-kayra-0001' } } }]);
    t.slack.emit('xapp-demo-beluga-0', { type: 'app_mention', channel: 'C0BUGS', user: 'U0ME', ts, thread_ts: post['ts'], text: '<@U0BELUGA> which?' });
    await waitFor(() => t.heard.length === 1);
    expect(t.heard[0]).toMatchObject({ whale: 'w1', owner: true, text: 'which?', where: '#bugs' });
  });
});

describe('a whale’s tokens', () => {
  it('never reach a teammate, the shared state or the log: only your own computers', async () => {
    const t = setup(fileHere());
    await t.whales.setup(KEY);
    await t.whales.add('w1');
    // Every way the app is handed on: a new member's welcome, a stale app sent again, a factory.
    t.slack.emit('xapp-demo-beluga-0', { type: 'app_mention', channel: 'C0BUGS', user: 'U0MIA', ts: '1799999999.1', text: '<@U0BELUGA> hi' });
    await waitFor(() => t.slack.calls.some((c) => c.method === 'chat.postEphemeral'));
    const shown = t.slack.calls.find((c) => c.method === 'chat.postEphemeral')!;
    const code = /code=([\w-]+)/.exec(JSON.stringify(shown.args))![1]!;
    t.bot.heardFriend('peer-mia-00000001', { k: 'connect', code });
    await waitFor(() => t.frames.some((f) => f.frame.k === 'welcome'));
    t.bot.heardFriend('peer-mia-00000001', { k: 'stale', m: { team: 'T0DEMO', channel: 'C0BUGS', ts: '1799999999.1', user: 'U0MIA' } });
    await waitFor(() => t.frames.some((f) => f.frame.k === 'rekey'));
    const secrets = t.whales.secretValues();
    expect(secrets).toHaveLength(4);
    const out = JSON.stringify([t.frames, t.actions, t.logs, t.bot.teamTokens(), t.slack.calls.map((c) => c.args)]);
    for (const secret of secrets) expect(out).not.toContain(secret);
    expect(t.frames.find((f) => f.frame.k === 'welcome')?.frame).toMatchObject({ whalesBy: 'Kayra' });
    for (const secret of secrets) expect(JSON.stringify(t.own)).toContain(secret);
  });
});
