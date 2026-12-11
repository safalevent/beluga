import { describe, expect, it } from 'vitest';
import { RENEW_BEFORE_MS, RETRY_AFTER_MS, IceSource, warpIn } from '../src/core/calls/ice.js';
import { generateIdentity } from '../src/net/crypto.js';
import { MAIL_LABEL } from '../src/net/mailbox/handler.js';
import { ICE_TTL_S, type IceEnv, handleIce, iceText, usableIceServers } from '../src/net/mailbox/ice.js';
import { signText } from '../src/net/mesh/keys.js';
import { RELAY_ONLY_PREF, STUN_SERVERS, bridgeCandidate, iceConfig, linePath, lineWords, renewIn, unreachableWords } from '../packages/mac/src/call/ice.js';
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

  it('keeps working servers through a failed renewal, even while it waits to ask again', async () => {
    let up = true;
    let asks = 0;
    let now = NOW;
    const fetch = (async (url: string, init: RequestInit) => {
      asks++;
      return up ? handleIce(new Request(url, init), env(), now) : new Response('{}', { status: 502 });
    }) as unknown as typeof globalThis.fetch;
    const ice = new IceSource({ identity: generateIdentity(), url: () => 'https://mailbox.test', fetch, now: () => now, warp: () => false });
    await ice.get();
    up = false;
    now += ICE_TTL_S * 1000 - RENEW_BEFORE_MS + 1;
    expect((await ice.get()).relay).toBe(true);
    expect((await ice.get()).relay).toBe(true);
    expect(asks).toBe(2);
  });

  it('says there is no relay without a TURN key, and when Cloudflare fails', async () => {
    expect((await handleIce(ask(), { fetch: cloudflare().fetch }, NOW)).status).toBe(503);
    expect((await handleIce(ask(), env({ fetch: cloudflare({ error: 'no' }, 500).fetch }), NOW)).status).toBe(502);
    expect((await handleIce(ask(), env({ fetch: cloudflare({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }] }).fetch }), NOW)).status).toBe(502);
    const throws = (async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    expect((await handleIce(ask(), env({ fetch: throws }), NOW)).status).toBe(502);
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

  it('falls back to no relay (STUN only) when the mailbox fails, logs it, and waits before asking again', async () => {
    let asks = 0;
    const down = (async () => {
      asks++;
      return new Response('{}', { status: 503 });
    }) as unknown as typeof fetch;
    const s = source({ fetch: down });
    expect(await s.ice.get()).toEqual({ iceServers: [], relay: false });
    expect(s.lines.join('\n')).toMatch(/no TURN relay.*STUN only/);
    await s.ice.get();
    expect(asks).toBe(1);
    s.tick(RETRY_AFTER_MS + 1);
    await s.ice.get();
    expect(asks).toBe(2);
  });

  it('keeps servers that still work when a renewal fails', async () => {
    let up = true;
    const identity = generateIdentity();
    let now = NOW;
    const fetch = (async (url: string, init: RequestInit) => (up ? handleIce(new Request(url, init), env(), now) : new Response('{}', { status: 502 }))) as unknown as typeof globalThis.fetch;
    const ice = new IceSource({ identity, url: () => 'https://mailbox.test', fetch, now: () => now, warp: () => false });
    await ice.get();
    up = false;
    now += ICE_TTL_S * 1000 - RENEW_BEFORE_MS + 1;
    expect((await ice.get()).relay).toBe(true);
    now += RENEW_BEFORE_MS;
    expect((await ice.get()).relay).toBe(false);
  });

  it('has no relay without a mailbox, and says when WARP is on', async () => {
    const s = source({ url: undefined, warp: true });
    expect(await s.ice.get()).toEqual({ iceServers: [], relay: false, vpn: 'warp' });
    expect(s.asks()).toBe(0);
  });

  it('knows WARP by its addresses', () => {
    expect(warpIn({ en0: [{ address: '192.168.1.5' }], utun4: [{ address: '172.16.0.2' }] })).toBe(true);
    expect(warpIn({ utun3: [{ address: '2606:4700:110:8a2e::1' }] })).toBe(true);
    expect(warpIn({ en0: [{ address: '192.168.1.5' }, { address: 'fe80::1' }] })).toBe(false);
  });
});

describe('a call line’s ICE servers (the window, macOS and Windows alike)', () => {
  const relay: IceView = { relay: true, expiresAt: NOW + 86_400_000, iceServers: [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'c' }] };

  it('is STUN only, as before, without a relay', () => {
    expect(iceConfig(undefined)).toEqual({ iceServers: [...STUN_SERVERS], iceTransportPolicy: 'all' });
    expect(iceConfig({ iceServers: [], relay: false })).toEqual({ iceServers: [...STUN_SERVERS], iceTransportPolicy: 'all' });
  });

  it('adds the relay after STUN, and still lets a direct path win', () => {
    const c = iceConfig(relay);
    expect(c.iceTransportPolicy).toBe('all');
    expect(c.iceServers[0]).toEqual(STUN_SERVERS[0]);
    expect(c.iceServers[1]).toEqual({ urls: relay.iceServers[0]!.urls, username: 'u', credential: 'c' });
  });

  it('forces the relay only when asked, and only when there is one', () => {
    expect(RELAY_ONLY_PREF).toBe('beluga.call.relayOnly');
    expect(iceConfig(relay, true).iceTransportPolicy).toBe('relay');
    expect(iceConfig(undefined, true).iceTransportPolicy).toBe('all');
  });

  it('asks for new servers an hour before they expire', () => {
    expect(renewIn(relay, NOW)).toBe(86_400_000 - 3_600_000);
    expect(renewIn({ ...relay, expiresAt: NOW + 1_000 }, NOW)).toBe(60_000);
    expect(renewIn(undefined, NOW)).toBeUndefined();
    expect(renewIn({ iceServers: [], relay: false }, NOW)).toBeUndefined();
  });
});

describe('call health: direct or relayed', () => {
  const stats = (local: string, remote: string, viaTransport = true) => [
    ...(viaTransport ? [{ id: 'T1', type: 'transport', selectedCandidatePairId: 'P1' }] : []),
    { id: 'P1', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'L1', remoteCandidateId: 'R1' },
    { id: 'P2', type: 'candidate-pair', state: 'failed', localCandidateId: 'L2', remoteCandidateId: 'R1' },
    { id: 'L1', type: 'local-candidate', candidateType: local },
    { id: 'L2', type: 'local-candidate', candidateType: 'host' },
    { id: 'R1', type: 'remote-candidate', candidateType: remote },
  ];

  it('reads the selected candidate pair', () => {
    expect(linePath(stats('host', 'srflx'))).toBe('direct');
    expect(linePath(stats('relay', 'srflx'))).toBe('relayed');
    expect(linePath(stats('srflx', 'relay', false))).toBe('relayed');
    expect(linePath([{ id: 'P1', type: 'candidate-pair', state: 'in-progress' }])).toBeUndefined();
  });

  it('knows a line through the friends’ link by its candidate (BLG-1237), even where WebKit hides the address', () => {
    const viaLink = stats('host', 'host').map((r) => (r.id === 'R1' ? { ...r, foundation: 'beluga', address: null } : r));
    expect(linePath(viaLink)).toBe('linked');
    expect(linePath(stats('host', 'host').map((r) => (r.id === 'R1' ? { ...r, address: '127.0.0.1' } : r)))).toBe('linked');
    expect(bridgeCandidate(51234)).toEqual({ candidate: 'candidate:beluga 1 udp 1 127.0.0.1 51234 typ host', sdpMLineIndex: 0 });
    expect(lineWords({ state: 'connected', rtt: 120, path: 'linked' })).toBe('120 ms away · through Beluga');
  });

  it('shows it in the line’s tooltip', () => {
    expect(lineWords({ state: 'connected', rtt: 24, path: 'direct' })).toBe('24 ms away · direct');
    expect(lineWords({ state: 'connected', rtt: 80, path: 'relayed' })).toBe('80 ms away · through the relay');
    expect(lineWords({ state: 'connected' })).toBe('connected');
  });
});

describe('the strip when a line won’t connect', () => {
  it('says computers, not Macs, and names WARP only when it is on here', () => {
    const plain = unreachableWords('safal', { iceServers: [], relay: false });
    expect(plain).toBe('Can’t reach safal for sound: your computers can’t connect directly. A VPN or firewall can block calls.');
    expect(plain).not.toMatch(/Mac|WARP/);
    expect(unreachableWords('safal', { iceServers: [], relay: false, vpn: 'warp' })).toMatch(/Cloudflare WARP is on on this computer/);
    expect(unreachableWords('safal', { iceServers: [], relay: true })).toBe('Can’t reach safal for sound, even through the relay. A firewall may be blocking calls.');
    expect(unreachableWords('safal', undefined)).not.toMatch(/Mac/);
  });
});
