import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FunnelMark, HookFunnel, type Ran } from '../src/core/sentinel/triggers/tailscale-funnel.js';
import type { HookProbe, TriggerDeps, WebhookTunnel } from '../src/core/sentinel/triggers/types.js';
import { ComputerAddresses } from '../src/core/sentinel/triggers/webhook-address.js';
import { lookMissed } from '../src/core/sentinel/triggers/webhook-missed.js';
import { WebhookHub, newSecret } from '../src/core/sentinel/triggers/webhook.js';
import { setup, until } from './sentinel-fakes.js';

/** Webhooks that keep their address and their posts (docs/sentinel.md §1, webhook). Tailscale, gh and the tunnels are fakes. */

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'sentinel-address-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const post = async (url: string, body = '{}'): Promise<number> => (await fetch(url, { method: 'POST', body })).status;
const quick: WebhookTunnel = async (port) => ({ url: `http://127.0.0.1:${port}`, close: () => undefined });
const triggers = (over: Partial<TriggerDeps> = {}): Partial<TriggerDeps> => ({ tunnel: quick, warmupMs: 0, ...over });

describe('accepted posts', () => {
  const make = () => setup({ dir, saveDelayMs: 0, triggers: triggers() as never });
  const whale = (s: ReturnType<typeof make>) => {
    // Its step waits for the agent, who never answers here: the run goes on until it is stopped.
    const w = s.sentinels.create({ name: 'Hook', trigger: { kind: 'webhook' }, steps: [{ kind: 'claude', name: 'Look', where: 'mac', prompt: 'Look' }] });
    s.sentinels.pause(w.id, false);
    return w;
  };
  const posts = () => readdirSync(path.join(dir, 'sentinel', 'posts'));
  const runsOf = (s: ReturnType<typeof make>, id: string) => s.sentinels.runsOf(id).filter((r) => r.trigger.kind === 'webhook');

  it('one that waited when Beluga closed starts its run after the restart, once; one that had its run doesn’t again', async () => {
    const s1 = setup({ dir, saveDelayMs: 0, reply: () => undefined, triggers: triggers() as never });
    const w = whale(s1);
    await until(() => s1.sentinels.webhookUrl(w.id).url !== undefined);
    const url = s1.sentinels.webhookUrl(w.id).url!;
    expect(await post(url, '{"n":1}')).toBe(202);
    // The first run goes on: the second post waits, and is on the disk, for you alone.
    expect(await post(url, '{"n":2}')).toBe(202);
    expect(posts()).toHaveLength(1);
    if (process.platform !== 'win32') expect(statSync(path.join(dir, 'sentinel', 'posts', posts()[0]!)).mode & 0o777).toBe(0o600);
    s1.sentinels.stopAll();
    expect(posts()).toHaveLength(1);

    const s2 = make();
    s2.sentinels.tick();
    const again = runsOf(s2, w.id).filter((r) => r.trigger.post && r.headline !== 'Beluga closed while it ran');
    expect(again).toHaveLength(1);
    expect(posts()).toHaveLength(0);
    s2.sentinels.tick();
    s2.sentinels.stopAll();
    const s3 = make();
    const before = runsOf(s3, w.id).length;
    s3.sentinels.tick();
    expect(runsOf(s3, w.id)).toHaveLength(before);
    s3.sentinels.stopAll();
  });

  it('a post whose run was written down before the crash has had it', () => {
    const s1 = make();
    const w = whale(s1);
    const run = s1.sentinels.start(w.id, 'event', { kind: 'webhook', summary: 'x', post: 'post_1' });
    s1.sentinels.stopAll();
    mkdirSync(path.join(dir, 'sentinel', 'posts'), { recursive: true });
    writeFileSync(path.join(dir, 'sentinel', 'posts', 'post_1.json'), JSON.stringify({ sentinelId: w.id, at: Date.now(), event: { summary: 'x' } }));
    const s2 = make();
    s2.sentinels.tick();
    expect(runsOf(s2, w.id).map((r) => r.id)).toEqual([run.id]);
    expect(posts()).toHaveLength(0);
    s2.sentinels.stopAll();
  });
});

describe('the hook server behind an address that stays', () => {
  it('answers its own check only while one is under way, and refuses a post it couldn’t keep', async () => {
    const secret = newSecret();
    let reaches: HookProbe | undefined;
    const hub = new WebhookHub({
      hook: () => ({ secret }),
      fire: () => false,
      onState: () => undefined,
      tunnel: async (port, _died, probe) => ((reaches = probe), { url: `http://127.0.0.1:${port}`, close: () => undefined }),
    });
    hub.add('sn_a');
    await until(() => hub.base() !== undefined);
    const base = hub.base()!;
    let asked = '';
    expect(await reaches!(base, async (url) => ((asked = url), (await fetch(url, { method: 'POST' })).text()))).toBe(true);
    expect(await post(asked)).toBe(404);
    expect(await reaches!(base, async () => 'OK')).toBe(false);
    expect(await post(`${base}/hook/beluga-check/${secret}`)).toBe(404);
    expect(await post(`${base}/hook/sn_a/${secret}`)).toBe(503);
    hub.close();
  });
});

/** A Tailscale that keeps a serve config as the real one does: a path goes alone, Funnel goes with a port's last path. */
function fakeTailscale(config: Record<string, any>, allowed = true) {
  const can = { allowed };
  const ran: string[] = [];
  const hp = (port: string) => `box.tail1.ts.net:${port}`;
  const ask = async (args: readonly string[]): Promise<Ran> => {
    if (args[0] === 'serve') return { code: 0, out: JSON.stringify(config), err: '' };
    ran.push(args.join(' '));
    // The real one also ends with 0 when Funnel still has to be allowed.
    if (!can.allowed) return { code: 0, out: 'To enable, visit:\n\n   https://login.tailscale.com/f/funnel?node=n1\n', err: '' };
    const port = args.find((a) => a.startsWith('--https='))!.slice(8);
    const at = args.find((a) => a.startsWith('--set-path='))!.slice(11);
    const handlers = { ...config.Web?.[hp(port)]?.Handlers };
    if (args.at(-1) === 'off') delete handlers[at];
    else handlers[at] = { Proxy: args.at(-1) };
    const left = Object.keys(handlers).length > 0;
    const { [hp(port)]: _w, ...web } = config.Web ?? {};
    const { [hp(port)]: _f, ...funnel } = config.AllowFunnel ?? {};
    const { [port]: _t, ...tcp } = config.TCP ?? {};
    config.Web = left ? { ...web, [hp(port)]: { Handlers: handlers } } : web;
    config.TCP = left ? { ...tcp, [port]: { HTTPS: true } } : tcp;
    config.AllowFunnel = left ? { ...funnel, [hp(port)]: true } : funnel;
    return { code: 0, out: '', err: '' };
  };
  let mark: FunnelMark | undefined;
  const funnel = new HookFunnel({ ask, self: async () => 'box.tail1.ts.net', mark: () => mark, setMark: (m) => void (mark = m) });
  return { config, ran, funnel, can, mark: () => mark };
}

describe('Tailscale Funnel', () => {
  const theirs = () => ({ TCP: { 443: { HTTPS: true } }, Web: { 'box.tail1.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } }, AllowFunnel: {} as Record<string, boolean> });

  it('never makes a port you serve privately public: takes a free one, keeps it, and removes only its own path', async () => {
    const t = fakeTailscale(theirs());
    expect(await t.funnel.open(5001)).toBe('https://box.tail1.ts.net:10000');
    expect(t.config.AllowFunnel).toEqual({ 'box.tail1.ts.net:10000': true });
    // After a restart another local port serves it, at the same address.
    expect(await t.funnel.open(5002)).toBe('https://box.tail1.ts.net:10000');
    await t.funnel.close();
    expect(t.config).toEqual(theirs());
    expect(await t.funnel.open(5003)).toBe('https://box.tail1.ts.net:10000');
    expect(t.ran.some((r) => r.includes('reset') || r.includes('--https=443'))).toBe(false);
  });

  it('leaves its port alone when you serve something there since, and says so', async () => {
    const t = fakeTailscale({});
    expect(await t.funnel.open(5001)).toBe('https://box.tail1.ts.net');
    await t.funnel.close();
    Object.assign(t.config, theirs());
    const before = t.ran.length;
    await expect(t.funnel.open(5001)).rejects.toThrow('Port 443 in Tailscale serves something else now');
    await t.funnel.leave();
    expect(t.ran).toHaveLength(before);
    expect(t.config).toEqual(theirs());
  });

  it('a path left by a crash stays known as Beluga’s when it can’t be replaced, and goes', async () => {
    const t = fakeTailscale({});
    await t.funnel.open(5001);
    t.can.allowed = false;
    await expect(t.funnel.open(5002)).rejects.toThrow();
    await expect(t.funnel.open(5003)).rejects.toThrow();
    t.can.allowed = true;
    await t.funnel.close();
    expect(t.config).toEqual({ TCP: {}, Web: {}, AllowFunnel: {} });
  });

  it('isn’t taken for open while Funnel still has to be allowed: the link is in the words', async () => {
    const t = fakeTailscale({}, false);
    await expect(t.funnel.open(5001)).rejects.toThrow('https://login.tailscale.com/f/funnel?node=n1');
    expect(t.mark()).toBeUndefined();
  });
});

describe('an address that changed', () => {
  it('is said once in the whale’s chat, until you copy the new one', async () => {
    let n = 0;
    const make = () => {
      const address = new ComputerAddresses({ dir, quick: async () => ({ url: `https://name-${++n}.trycloudflare.com`, close: () => undefined }), ngrok: async () => ({ close: () => undefined }), tailscale: { ask: async () => ({ code: 1, out: '', err: '' }), self: async () => 'x' } });
      return setup({ dir, saveDelayMs: 0, triggers: { address, warmupMs: 0 } as never });
    };
    const said = (s: ReturnType<typeof make>) => s.store.getState().log.filter((l) => l.type === 'chat' && l.text.startsWith('My address changed')).length;
    const up = (s: ReturnType<typeof make>) => until(() => s.store.getState().sentinel.webhook?.ready === true);
    const s1 = make();
    const w = s1.sentinels.create({ name: 'Hook', trigger: { kind: 'webhook' }, steps: [{ kind: 'notify', name: 'Tell me', phone: false }] });
    s1.sentinels.pause(w.id, false);
    await up(s1);
    s1.sentinels.webhookCopied(w.id);
    s1.sentinels.stopAll();
    const s2 = make();
    await up(s2);
    expect(said(s2)).toBe(1);
    expect(s2.sentinels.webhookUrl(w.id).changed).toBe(true);
    s2.sentinels.stopAll();
    const s3 = make();
    await up(s3);
    expect(s3.sentinels.webhookUrl(w.id).changed).toBe(true);
    // The first restart's word is all there is (the log may be kept across them or not).
    expect(said(s3)).toBeLessThanOrEqual(1);
    s3.sentinels.webhookCopied(w.id);
    expect(s3.sentinels.webhookUrl(w.id).changed).toBeUndefined();
    s3.sentinels.stopAll();
    expect(readFileSync(path.join(dir, 'webhook-address.json'), 'utf8')).not.toMatch(/[0-9a-f]{64}/);
  });
});

describe('what GitHub couldn’t deliver', () => {
  it('comes once, oldest first: not what arrived, was refused, was seen, or was sent before it listened', async () => {
    const hookPath = `/hook/sn_a/${newSecret()}`;
    const d = (id: string, guid: string, status_code: number, delivered_at: string, event = 'push') => ({ id, guid, status_code, delivered_at, event });
    const big = '9007199254740993';
    const tries = [
      d('8', 'late', 502, '2026-12-30T12:00:00Z'),
      d(big, 'early', 530, '2026-12-30T11:00:00Z'),
      d('6', 'retried', 200, '2026-12-30T11:30:00Z'),
      d('5', 'retried', 502, '2026-12-30T11:20:00Z'),
      d('4', 'unsigned', 401, '2026-12-30T11:10:00Z'),
      d('3', 'seen', 504, '2026-12-30T11:05:00Z'),
      d('2', 'before', 502, '2026-12-30T09:00:00Z'),
      d('1', 'hello', 502, '2026-12-30T11:00:00Z', 'ping'),
    ];
    const gh = async (args: readonly string[]): Promise<string> => {
      const at = args.at(-1)!;
      if (at.endsWith('/hooks?per_page=100')) return JSON.stringify([{ id: 1, config: { url: 'https://other.example.com/hook' } }, { id: 2, config: { url: `https://old-name.trycloudflare.com${hookPath}` } }]);
      if (at.endsWith('/hooks/2/deliveries?per_page=100')) return JSON.stringify(tries).replace(/"id":"(\d+)"/g, '"id":$1');
      const id = /\/hooks\/2\/deliveries\/(\d+)$/.exec(at)![1]!;
      const it = tries.find((t) => t.id === id)!;
      return JSON.stringify({ id: 1, request: { headers: { 'X-GitHub-Event': 'push', 'X-GitHub-Delivery': it.guid }, payload: { id: 42, guid: it.guid } } });
    };
    const repo = { host: 'github.com', owner: 'bob', repo: 'api', url: 'https://github.com/bob/api' };
    const cursor = { since: Date.parse('2026-12-30T10:00:00Z'), seen: ['seen'] };
    const got = await lookMissed(gh, repo, hookPath, cursor);
    expect(got!.events.map((e) => (e.payload as { body: unknown }).body)).toEqual([{ id: 42, guid: 'early' }, { id: 42, guid: 'late' }]);
    expect((await lookMissed(gh, repo, hookPath, got!.cursor))!.events).toEqual([]);
    expect(await lookMissed(gh, repo, '/hook/sn_b/x', cursor)).toBeUndefined();
  });
});

