import type { IceView } from '@beluga/shared/calls.js';

/**
 * How a call's lines connect (BLG-1232). Public STUN finds each computer's own address, so two
 * computers talk directly when they can. When they can't (a VPN like Cloudflare WARP, a strict NAT
 * or firewall, UDP blocked), the TURN relay from `calls.ice` carries the call: over UDP or TCP on
 * 3478, or TLS on 443, which passes nearly every firewall. ICE always prefers a direct path, so the
 * relay is only the fallback. The same code runs on macOS and Windows (one app, one WebView path).
 */

/** Public STUN only: it finds each computer's address; the call itself never goes through it. */
export const STUN_SERVERS: readonly RTCIceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

/** Set to "1" in this window's localStorage to force every line through the relay (testing the relay). */
export const RELAY_ONLY_PREF = 'beluga.call.relayOnly';

/** Ask for new credentials this long before they expire. */
const RENEW_BEFORE_MS = 3_600_000;
/** And never sooner than this (credentials that are nearly out, or a clock that's off). */
const RENEW_MIN_MS = 60_000;

export interface IceConfig {
  readonly iceServers: RTCIceServer[];
  readonly iceTransportPolicy: RTCIceTransportPolicy;
}

/**
 * STUN, plus the relay when there is one. `relayOnly` (a test) sends everything through the relay,
 * but only when there is one: without it, a forced relay would be a call with no sound.
 */
export function iceConfig(view: IceView | undefined, relayOnly = false): IceConfig {
  const relay = view?.relay ? view.iceServers.filter((s) => s.urls.length) : [];
  const servers: RTCIceServer[] = [
    ...STUN_SERVERS.map((s) => ({ ...s })),
    ...relay.map((s) => ({ urls: [...s.urls], ...(s.username !== undefined ? { username: s.username } : {}), ...(s.credential !== undefined ? { credential: s.credential } : {}) })),
  ];
  return { iceServers: servers, iceTransportPolicy: relayOnly && relay.length ? 'relay' : 'all' };
}

/** When to ask for new credentials (ms from now); undefined when these don't expire. */
export function renewIn(view: IceView | undefined, now: number): number | undefined {
  if (!view?.relay || view.expiresAt === undefined) return undefined;
  return Math.max(RENEW_MIN_MS, view.expiresAt - now - RENEW_BEFORE_MS);
}

/** `linked`: through the friends' link, carried by the two daemons (BLG-1237). */
export type LinePath = 'direct' | 'relayed' | 'linked';

/** Where the daemon listens for a line through the friends' link: only ever on this computer. */
export const BRIDGE_HOST = '127.0.0.1';
/** The bridge candidate's foundation: how its stats are found again (WebKit hides addresses there). */
export const BRIDGE_FOUNDATION = 'beluga';

/**
 * The daemon's port as a remote candidate (BLG-1237): a host candidate on 127.0.0.1 with priority 1,
 * the lowest, so every direct or relayed path is tried before it and wins when it works.
 */
export function bridgeCandidate(port: number): RTCIceCandidateInit {
  return { candidate: `candidate:${BRIDGE_FOUNDATION} 1 udp 1 ${BRIDGE_HOST} ${port} typ host`, sdpMLineIndex: 0 };
}

/** The fields of a WebRTC stats report this reads. */
export interface IceStat {
  readonly id?: string;
  readonly type?: string;
  readonly state?: string;
  readonly nominated?: boolean;
  readonly selected?: boolean;
  readonly localCandidateId?: string;
  readonly remoteCandidateId?: string;
  readonly candidateType?: string;
  readonly address?: string | null;
  readonly ip?: string | null;
  readonly foundation?: string;
  readonly selectedCandidatePairId?: string;
}

/**
 * Whether a line goes straight between the two computers or through the relay: from the selected
 * candidate pair (the transport's, or the succeeded nominated one), relayed when either end of it
 * is a relay candidate.
 */
export function linePath(reports: Iterable<IceStat>): LinePath | undefined {
  const all = [...reports];
  const byId = new Map(all.filter((r) => r.id).map((r) => [r.id!, r]));
  const chosen = all.find((r) => r.type === 'transport' && r.selectedCandidatePairId)?.selectedCandidatePairId;
  const pairs = all.filter((r) => r.type === 'candidate-pair');
  const pair = (chosen ? byId.get(chosen) : undefined) ?? pairs.find((r) => r.selected) ?? [...pairs].reverse().find((r) => r.state === 'succeeded' && r.nominated);
  if (!pair) return undefined;
  const remote = pair.remoteCandidateId ? byId.get(pair.remoteCandidateId) : undefined;
  if (remote?.foundation === BRIDGE_FOUNDATION || (remote?.address ?? remote?.ip) === BRIDGE_HOST) return 'linked';
  const ends = [pair.localCandidateId, pair.remoteCandidateId].map((id) => (id ? byId.get(id)?.candidateType : undefined));
  if (ends.every((t) => t === undefined)) return undefined;
  return ends.includes('relay') ? 'relayed' : 'direct';
}

/**
 * The strip's words when a line won't connect. "Your computers": either side may be a Mac or a
 * Windows PC. WARP is named only when it's on here, the likely cause; with the relay there too, it
 * says the relay was tried.
 */
export function unreachableWords(who: string, view: IceView | undefined): string {
  const warp = view?.vpn === 'warp' ? ' Cloudflare WARP is on on this computer: turn it off and try again.' : '';
  if (view?.relay) return `Can’t reach ${who} for sound, even through the relay.${warp || ' A firewall may be blocking calls.'}`;
  return `Can’t reach ${who} for sound: your computers can’t connect directly.${warp || ' A VPN or firewall can block calls.'}`;
}

/** A line's quality in words for a tooltip ("24 ms away · direct", "connecting…"); relayed: through the TURN relay (BLG-1232). */
export function lineWords(line: { readonly state: string; readonly rtt?: number; readonly path?: LinePath } | undefined): string {
  if (!line) return 'connecting…';
  if (line.state === 'failed') return 'can’t reach them right now';
  if (line.state === 'connecting') return 'connecting…';
  const how = line.path === 'relayed' ? ' · through the relay' : line.path === 'linked' ? ' · through Beluga' : line.path === 'direct' ? ' · direct' : '';
  return `${line.rtt !== undefined ? `${line.rtt} ms away` : 'connected'}${how}`;
}
