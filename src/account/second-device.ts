import { deviceId } from '../companion/devices.js';
import type { DeviceRoster } from '../companion/protocol.js';
import { TAKEOVER_MS, type Lease } from '../machines/lease.js';
import type { Identity } from '../net/crypto.js';

/**
 * Signing in with an account file where the account already lives (BLG-1347). Without this, the
 * file makes a second you, the same fault as a copied folder: two installs on the friends network
 * with one identity. So before the network starts here:
 *
 *  - The lease (machines/lease.ts) is read with the identity from the file. A fresh lease of another
 *    install, or a device set that names other devices of yours, means the account is live
 *    elsewhere: this install enrols itself as one more peer (machines/enrol-self.ts, BLG-1335) and
 *    shows your network through the holder, which stays as it is.
 *  - Nothing else: no fresh lease and no other devices. This device becomes the holder.
 *
 * Refused, rather than guessed, when the account is live elsewhere and this build can't enrol:
 * never a second you.
 */

/** Where the account runs after signing in here. */
export type Placement = { readonly kind: 'holder' } | { readonly kind: 'peer'; readonly holder: { readonly id: string; readonly name: string } };

/** What enrolling as a peer gives back (enrol-self.ts's result, the part read here). */
export interface EnrolOutcome {
  readonly network: 'here' | { readonly id: string; readonly name: string };
}

export interface EnrolRequest {
  readonly identity: Identity;
  readonly devset?: { readonly roster: DeviceRoster; readonly forgotten: DeviceRoster['forgotten'] };
  readonly lease: () => Promise<Lease | undefined>;
}

export interface SecondDeviceDeps {
  /** The lease as it stands, read with `identity`; undefined when nobody holds one (or it can't be read). */
  readonly readLease: (identity: Identity) => Promise<Lease | undefined>;
  /** Enrol this install as a peer (enrol-self.ts); missing in a build without it. */
  readonly enrol?: (request: EnrolRequest) => Promise<EnrolOutcome>;
  /** This install's own device key (hex), when it has one: a set naming only it is not "elsewhere". */
  readonly selfDevice?: () => string | undefined;
  readonly now?: () => number;
}

/** The other devices a device set names (phones aside: they never run your network). */
export function otherDevices(roster: DeviceRoster | undefined, self?: string): ReadonlyArray<{ id: string; name: string }> {
  if (!roster) return [];
  const forgotten = (c: DeviceRoster['devices'][number]): boolean => roster.forgotten.some((f) => f.device === c.device && f.at >= c.issuedAt);
  return roster.devices.filter((c) => !forgotten(c) && c.device !== self && c.platform !== 'android' && c.platform !== 'ios').map((c) => ({ id: deviceId(c), name: c.name }));
}

/** A lease another install renewed within the takeover window: the account is live there. */
export const freshLease = (lease: Lease | undefined, now: number): Lease | undefined => (lease && now - lease.at < TAKEOVER_MS ? lease : undefined);

/** Decide, and enrol when the account lives elsewhere. Runs after the file's account is in place, before the network starts. */
export async function placeSignedIn(deps: SecondDeviceDeps, identity: Identity, roster: DeviceRoster | undefined): Promise<Placement> {
  const now = deps.now ?? Date.now;
  const lease = await deps.readLease(identity).catch(() => undefined);
  const self = deps.selfDevice?.();
  const fresh = freshLease(lease, now());
  // A lease this install holds itself (signing in again where it ran) is not elsewhere.
  const live = fresh && (!self || fresh.holder !== self.slice(0, 16)) ? fresh : undefined;
  const others = otherDevices(roster, self);
  if (!live && !others.length) return { kind: 'holder' };
  if (!deps.enrol) {
    const where = live?.name ?? others[0]?.name ?? 'another device';
    throw new Error(`This account is live on ${where}. This Beluga can't join it as another device yet, so it didn't sign in: that would make a second you.`);
  }
  const outcome = await deps.enrol({ identity, ...(roster ? { devset: { roster, forgotten: roster.forgotten } } : {}), lease: async () => lease });
  return outcome.network === 'here' ? { kind: 'holder' } : { kind: 'peer', holder: outcome.network };
}

/** The words the sign-in says for each. */
export function placementWords(placement: Placement, here: string): string {
  return placement.kind === 'holder' ? `${here} runs your account on the network now.` : `${here} is one more device of yours. Your account stays on ${placement.holder.name}, and this one shows it from there.`;
}
