import type { DaemonFrame } from './protocol.js';

/**
 * How big one message may be on a link to a computer of yours or a factory. The side that hears a
 * bigger one closes the link (or drops the message), and every call on it fails. So the side that
 * answers checks first, and an answer that is too big fails only its own call.
 */

/** Any link (net/transport.ts closes it on more). As much as a screen's socket takes (daemon/server.ts MAX_FRAME_BYTES). */
export const MAX_LINK_BYTES = 8 * 1024 * 1024;
/** A member daemon's one link to a factory (factory/member-link.ts): the biggest frame it reads, in characters. */
export const MAX_FEED_CHARS = 4 * 1024 * 1024;

const mb = (n: number): string => `${Math.ceil((n / 1024 / 1024) * 10) / 10} MB`;

/** What the caller hears in place of an answer that can't go over its link. */
export const tooBigToAnswer = (size: number, max: number): string => `The answer is too big for the link (${mb(size)}, and one answer can be up to ${mb(max)}). What you asked for was done there; only its answer didn’t come.`;

/** `frame` when its text fits the link, else the same call's failure. `feed`: a member daemon's factory link. */
export function fittingAnswer(frame: DaemonFrame, text: string, feed: boolean): DaemonFrame {
  if (frame.t !== 'result') return frame;
  const max = feed ? MAX_FEED_CHARS : MAX_LINK_BYTES;
  const size = feed ? text.length : Buffer.byteLength(text);
  return size > max ? { t: 'result', id: frame.id, ok: false, error: tooBigToAnswer(size, max) } : frame;
}
