import { peerIdOf, signedBy } from './handler.js';

/**
 * TURN for calls (BLG-1232): a call's line goes through a relay when the two computers can't reach
 * each other directly (a VPN like Cloudflare WARP, a strict NAT or firewall, UDP blocked). The
 * relay is Cloudflare Realtime TURN; its key stays in the mailbox Worker (a secret there, never in
 * the repo or in Beluga), and a Beluga asks it for short-lived credentials when a call starts.
 *
 * - `POST /v1/ice` `{key, at, sig}`: a Beluga identity key signs `ice:<its peer id>:<at>` within
 *   five minutes of the Worker's clock. Answers `{iceServers, expiresAt}`.
 * - Rate-limited by peer id and by address, so one key (or one machine making keys) can't run up
 *   the relay's bill. Identity keys cost nothing to make, so the signature only proves a Beluga
 *   asked; the limits are what cap the cost. A signed ask holds for five minutes (no nonce): one
 *   replayed only gets more short-lived, rate-limited credentials.
 *
 * Plain Web Crypto and fetch types only: the Worker runs it, the tests with a fake Cloudflare.
 */

/** How long one set of credentials lasts (seconds): a day; a longer call gets new ones before then. */
export const ICE_TTL_S = 86_400;
const CLOCK_SKEW_MS = 5 * 60_000;
const B64 = /^[A-Za-z0-9+/=]{40,200}$/;
const CLOUDFLARE_TURN = 'https://rtc.live.cloudflare.com/v1/turn/keys';
const UPSTREAM_TIMEOUT_MS = 8_000;

export interface IceServer {
  readonly urls: readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

export interface IceEnv {
  /** The TURN key's id and API token (Worker secrets `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`); none: no relay here. */
  readonly keyId?: string;
  readonly token?: string;
  /** False when this Beluga asked too often (a Workers rate limit binding); none: no limit. */
  readonly allow?: (key: string) => Promise<boolean>;
  /** The same for one address, with more room: an office or a VPN puts many Belugas behind one. */
  readonly allowAddress?: (key: string) => Promise<boolean>;
  readonly fetch?: typeof fetch;
  readonly ttl?: number;
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const refuse = (status: number, error: string): Response => json({ error }, status);

/** The text a Beluga signs to ask for credentials. */
export const iceText = (peerId: string, at: number): string => `ice:${peerId}:${at}`;

/**
 * What a browser can use of Cloudflare's answer: stun/turn/turns URLs only, never port 53 (browsers
 * block it, and a candidate there only waits out its timeout). Accepts one server or a list.
 */
export function usableIceServers(raw: unknown): IceServer[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const out: IceServer[] = [];
  for (const s of list.slice(0, 8)) {
    if (!s || typeof s !== 'object') continue;
    const { urls, username, credential } = s as Record<string, unknown>;
    const all = (Array.isArray(urls) ? urls : [urls]).filter((u): u is string => typeof u === 'string' && u.length <= 200);
    const kept = all.filter((u) => /^(stun|turns?):[\w.-]+(:\d+)?(\?transport=(udp|tcp))?$/.test(u) && !/:53(\?|$)/.test(u));
    if (!kept.length) continue;
    const turn = kept.some((u) => u.startsWith('turn'));
    if (turn && (typeof username !== 'string' || typeof credential !== 'string')) continue;
    out.push({ urls: kept, ...(turn ? { username: username as string, credential: credential as string } : {}) });
  }
  return out;
}

async function bodyOf(req: Request): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await req.text();
    if (text.length > 2_000) return undefined;
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Short-lived TURN credentials for a Beluga that signed its ask just now. */
export async function handleIce(req: Request, env: IceEnv, now = Date.now()): Promise<Response> {
  if (req.method !== 'POST') return refuse(405, 'POST only');
  const b = await bodyOf(req);
  if (!b) return refuse(400, 'Not JSON, or too big');
  const { key, at, sig } = b;
  if (typeof key !== 'string' || !B64.test(key) || typeof at !== 'number' || typeof sig !== 'string' || sig.length > 200) return refuse(400, 'Bad ask');
  if (Math.abs(now - at) > CLOCK_SKEW_MS) return refuse(403, 'Clock too far off');
  const peer = await peerIdOf(key);
  if (!(await signedBy(key, iceText(peer, at), sig))) return refuse(403, 'Not signed');
  const ip = req.headers.get('cf-connecting-ip') ?? '';
  const busy = (env.allow && !(await env.allow(`peer:${peer}`))) || (ip && env.allowAddress && !(await env.allowAddress(`ip:${ip}`)));
  if (busy) return refuse(429, 'Too many asks: try again in a minute');
  if (!env.keyId || !env.token) return refuse(503, 'No relay here');
  const ttl = env.ttl ?? ICE_TTL_S;
  try {
    const res = await (env.fetch ?? fetch)(`${CLOUDFLARE_TURN}/${encodeURIComponent(env.keyId)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) return refuse(502, `The relay said ${res.status}`);
    const iceServers = usableIceServers(((await res.json()) as { iceServers?: unknown })?.iceServers);
    if (!iceServers.some((s) => s.urls.some((u) => u.startsWith('turn')))) return refuse(502, 'The relay gave no TURN servers');
    return json({ iceServers, expiresAt: now + ttl * 1000 });
  } catch {
    return refuse(502, 'The relay didn’t answer');
  }
}
