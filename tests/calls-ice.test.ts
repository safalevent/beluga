import { describe, expect, it } from 'vitest';
import { RENEW_BEFORE_MS, IceSource } from '../src/core/calls/ice.js';
import { generateIdentity } from '../src/net/crypto.js';
import { MAIL_LABEL } from '../src/net/mailbox/handler.js';
import { ICE_TTL_S, type IceEnv, handleIce, iceText, usableIceServers } from '../src/net/mailbox/ice.js';
import { signText } from '../src/net/mesh/keys.js';
import { STUN_SERVERS, iceConfig } from '../packages/mac/src/call/ice.js';
import type { IceView } from '../src/shared/calls.js';

/** BLG-1232: calls fall back to a TURN relay when two computers can't connect directly. */

/** What Cloudflare's generate-ice-servers answers (its documented shape). */
const CLOUDFLARE_ANSWER = {
  iceServers: [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
    {
      urls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turn:turn.cloudflare.com:53?transport=udp',
        'turn:turn.cloudflare.com:3478?transport=tcp',
        'turn:turn.cloudflare.com:80?transport=tcp',
        'turns:turn.cloudflare.com:5349?transport=tcp',
        'turns:turn.cloudflare.com:443?transport=tcp',
      ],
      username: 'u-123',
      credential: 'c-456',
    },
  ],
};

function cloudflare(answer: unknown = CLOUDFLARE_ANSWER, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const NOW = 1_800_000_000_000;

function ask(identity = generateIdentity(), at = NOW, opts: { sig?: string; ip?: string } = {}): Request {
  const sig = opts.sig ?? signText(identity, MAIL_LABEL, iceText(identity.peerId, at));
  return new Request('https://mailbox.test/v1/ice', { method: 'POST', headers: { 'content-type': 'application/json', ...(opts.ip ? { 'cf-connecting-ip': opts.ip } : {}) }, body: JSON.stringify({ key: identity.publicKey, at, sig }) });
}

const env = (over: Partial<IceEnv> = {}): IceEnv => ({ keyId: 'key-1', token: 'token-1', fetch: cloudflare().fetch, ...over });

describe('the mailbox Worker’s /v1/ice', () => {
  it('gives a signed Beluga short-lived TURN servers over udp, tcp and TLS on 443', async () => {
    const cf = cloudflare();
    const res = await handleIce(ask(), env({ fetch: cf.fetch }), NOW);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { iceServers: { urls: string[]; username?: string; credential?: string }[]; expiresAt: number };
    const urls = body.iceServers.flatMap((s) => s.urls);
    expect(urls).toContain('turn:turn.cloudflare.com:3478?transport=udp');
    expect(urls).toContain('turn:turn.cloudflare.com:3478?transport=tcp');
    expect(urls).toContain('turns:turn.cloudflare.com:443?transport=tcp');
    // Browsers block port 53: never handed out.
    expect(urls.some((u) => /:53(\?|$)/.test(u))).toBe(false);
    expect(body.iceServers.find((s) => s.urls.some((u) => u.startsWith('turn')))).toMatchObject({ username: 'u-123', credential: 'c-456' });
    expect(body.expiresAt).toBe(NOW + ICE_TTL_S * 1000);
    // The TURN key's token goes to Cloudflare only, with a day's TTL.
    expect(cf.calls[0]!.url).toBe('https://rtc.live.cloudflare.com/v1/turn/keys/key-1/credentials/generate-ice-servers');
    expect((cf.calls[0]!.init.headers as Record<string, string>)['authorization']).toBe('Bearer token-1');
    expect(JSON.parse(String(cf.calls[0]!.init.body))).toEqual({ ttl: ICE_TTL_S });
    expect(JSON.stringify(body)).not.toContain('token-1');
  });

  it('refuses an unsigned, wrongly signed or stale ask, and GET', async () => {
    const me = generateIdentity();
    const other = generateIdentity();
    expect((await handleIce(ask(me, NOW, { sig: signText(other, MAIL_LABEL, iceText(me.peerId, NOW)) }), env(), NOW)).status).toBe(403);
    expect((await handleIce(ask(me, NOW, { sig: signText(me, MAIL_LABEL, iceText(me.peerId, NOW + 1)) }), env(), NOW)).status).toBe(403);
    expect((await handleIce(ask(me, NOW - 10 * 60_000), env(), NOW)).status).toBe(403);
    expect((await handleIce(new Request('https://mailbox.test/v1/ice'), env(), NOW)).status).toBe(405);
    expect((await handleIce(new Request('https://mailbox.test/v1/ice', { method: 'POST', body: 'nope' }), env(), NOW)).status).toBe(400);
  });

  it('is rate-limited per Beluga and per address', async () => {
    const seen: string[] = [];
    const allow = async (key: string) => {
      seen.push(key);
      return !key.startsWith('ip:');
    };
    const me = generateIdentity();
    const res = await handleIce(ask(me, NOW, { ip: '203.0.113.9' }), env({ allow, allowAddress: allow }), NOW);
    expect(res.status).toBe(429);
    expect(seen).toEqual([`peer:${me.peerId}`, 'ip:203.0.113.9']);
    // One Beluga that asked too often is refused before its address is counted.
    seen.length = 0;
    const busy = await handleIce(ask(me, NOW), env({ allow: async () => false, allowAddress: allow }), NOW);
    expect(busy.status).toBe(429);
    expect(seen).toEqual([]);
  });

  it('keeps only what a browser can use', () => {
    expect(usableIceServers({ urls: 'turn:a.example:3478', username: 'u', credential: 'c' })).toEqual([{ urls: ['turn:a.example:3478'], username: 'u', credential: 'c' }]);
    expect(usableIceServers([{ urls: ['turn:a.example:3478'] }])).toEqual([]);
    expect(usableIceServers([{ urls: ['http://evil.example', 'javascript:x'] }])).toEqual([]);
    expect(usableIceServers('nope')).toEqual([]);
  });
});

describe('the daemon’s TURN servers (calls.ice)', () => {
  function source(opts: { url?: string; fetch?: typeof fetch; warp?: boolean } = {}) {
    let now = NOW;
    const lines: string[] = [];
    const identity = generateIdentity();
    const worker = env();
    let asks = 0;
    const fetch =
      opts.fetch ??
      ((async (url: string, init: RequestInit) => {
        asks++;
        return handleIce(new Request(url, init), worker, now);
      }) as unknown as typeof globalThis.fetch);
    const ice = new IceSource({ identity, url: () => ('url' in opts ? opts.url : 'https://mailbox.test/'), fetch, now: () => now, log: (l) => lines.push(l), warp: () => opts.warp ?? false });
    return { ice, lines, asks: () => asks, tick: (ms: number) => (now += ms) };
  }

  it('asks the mailbox with a signed request and keeps the answer until shortly before it expires', async () => {
    const s = source();
    const first = await s.ice.get();
    expect(first.relay).toBe(true);
    expect(first.iceServers.some((x) => x.urls.includes('turns:turn.cloudflare.com:443?transport=tcp'))).toBe(true);
    await s.ice.get();
    expect(s.asks()).toBe(1);
    s.tick(ICE_TTL_S * 1000 - RENEW_BEFORE_MS + 1);
    const renewed = await s.ice.get();
    expect(s.asks()).toBe(2);
    expect(renewed.expiresAt).toBeGreaterThan(first.expiresAt!);
  });
});

describe('a call line’s ICE servers (the window, macOS and Windows alike)', () => {
  const relay: IceView = { relay: true, expiresAt: NOW + 86_400_000, iceServers: [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'c' }] };

  it('adds the relay after STUN, and still lets a direct path win', () => {
    const c = iceConfig(relay);
    expect(c.iceTransportPolicy).toBe('all');
    expect(c.iceServers[0]).toEqual(STUN_SERVERS[0]);
    expect(c.iceServers[1]).toEqual({ urls: relay.iceServers[0]!.urls, username: 'u', credential: 'c' });
  });
});
