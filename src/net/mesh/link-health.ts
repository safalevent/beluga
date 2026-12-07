import type { LinkHealth } from './link.js';

/**
 * When a friend's link counts as slow (BLG-1207). It still answers pings then, so it reads as
 * online, but a ring or a message waits behind everything else: it comes minutes late or not at all.
 */
/** Bytes waiting to go out to them. */
export const SLOW_BACKLOG_BYTES = 256 * 1024;
/** The route's round trip. */
export const SLOW_RTT_MS = 2_000;
/** How long the oldest of their frames has waited here for its turn. */
export const SLOW_WAIT_MS = 10_000;

/** The kinds of frame this Mac sent them most, for the note: "team 2.1 MB, g_entries 300 KB". */
const TOP_KINDS = 3;

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** The black box's line for a slow link, or undefined when it's fine. */
export function slowLinkNote(name: string, health: LinkHealth, waitedMs: number, waiting: number): string | undefined {
  const parts: string[] = [];
  if (health.backlogBytes >= SLOW_BACKLOG_BYTES) parts.push(`${formatBytes(health.backlogBytes)} waits to go to them`);
  if (health.rttMs !== undefined && health.rttMs >= SLOW_RTT_MS) parts.push(`the round trip takes ${(health.rttMs / 1000).toFixed(1)} s`);
  if (waitedMs >= SLOW_WAIT_MS) parts.push(`${waiting} of their frames wait here, the oldest for ${Math.round(waitedMs / 1000)} s`);
  if (!parts.length) return undefined;
  const top = health.sent.slice(0, TOP_KINDS).map((s) => `${s.kind} ${formatBytes(s.bytes)}`);
  return `The link to ${name} is slow: ${parts.join('; ')}${top.length ? `. Sent to them most: ${top.join(', ')}` : ''}`;
}
