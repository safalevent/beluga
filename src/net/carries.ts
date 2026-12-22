/**
 * Does a direct link carry anything? (BLG-1724) hyperdht says a link is open before a packet crossed
 * it: its handshake went through the DHT. When the other computer let its end go in that moment, the
 * link is open here only, and everything sent on it is lost until it times out some 13 s later. The
 * other end answers the stream's first packet by itself, so silence means nobody is there.
 */

/** The parts of a UDX stream this reads: what came in on it so far. */
interface CountsPackets {
  readonly packetsReceived?: number;
  readonly destroyed?: boolean;
}

/** Several times UDX's own first resend (1 s), so one lost packet never condemns a good link. */
export const CARRIES_MS = 4_000;
const LOOK_EVERY_MS = 10;

const packetsOf = (raw: CountsPackets): number | undefined => {
  try {
    return raw.packetsReceived;
  } catch {
    // Its native side is gone already: closed.
    return undefined;
  }
};

/** True once something came in from the other side; false when nothing did in `ms`, or it closed. A stream that doesn't count packets (the relay's, TCP's: both prove themselves while opening) is true at once. */
export function carries(stream: object, ms = CARRIES_MS): Promise<boolean> {
  const raw = (stream as { rawStream?: CountsPackets | null }).rawStream;
  if (!raw || typeof packetsOf(raw) !== 'number') return Promise.resolve(true);
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const look = (): void => {
      if (raw.destroyed) return resolve(false);
      if ((packetsOf(raw) ?? 0) > 0) return resolve(true);
      if (Date.now() >= until) return resolve(false);
      setTimeout(look, LOOK_EVERY_MS);
    };
    look();
  });
}
