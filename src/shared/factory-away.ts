import { z } from 'zod';

/**
 * Why a factory can't be reached, and how each screen says it (the sidebar's row, the strip above
 * the message box, the phone). Browser-safe. Worked out here, never sent by the factory.
 */
export const FACTORY_AWAY = [
  /** Tailscale is off on this computer. */
  'tailscale_off',
  /** Tailscale here is logged out, or its key expired. */
  'tailscale_login',
  /** Tailscale isn't installed here. */
  'tailscale_missing',
  /** Tailscale is on here, but the factory isn't among this account's computers. */
  'tailscale_account',
  /** The factory itself isn't on Tailscale now: turned off, or its Tailscale is down (it can't be told which). */
  'factory_off_tailscale',
  /** Its computer answers, and Beluga there doesn't run. */
  'beluga_stopped',
  /** No answer for a while, and no cause found. */
  'unknown',
] as const;
export const FactoryAway = z.enum(FACTORY_AWAY);
export type FactoryAway = z.infer<typeof FactoryAway>;

export interface AwayWords {
  /** Two or three words, for the factory's row. */
  readonly label: string;
  readonly title: string;
  readonly sub: string;
  /** What the one button says. */
  readonly action: string;
}

/** `here`: this computer as the screen calls it ("this Mac", "your computer"). */
export function awayWords(away: FactoryAway, name: string, here: string): AwayWords {
  const goesOn = `Work on ${name} continues.`;
  switch (away) {
    case 'tailscale_off':
      return { label: 'Tailscale off', title: `Tailscale is off on ${here}`, sub: goesOn, action: 'Turn On Tailscale' };
    case 'tailscale_login':
      return { label: 'Log in to Tailscale', title: `Log in to Tailscale to reach ${name}`, sub: goesOn, action: 'Log In' };
    case 'tailscale_missing':
      return { label: 'No Tailscale', title: `Tailscale isn’t installed on ${here}`, sub: `${name} is reached only through it.`, action: 'Get Tailscale' };
    case 'tailscale_account':
      return { label: 'Other account', title: `${name} isn’t on this Tailscale account`, sub: 'Switch Tailscale to your company account.', action: 'Open Tailscale' };
    case 'factory_off_tailscale':
      return { label: 'Not on Tailscale', title: `${name} isn’t on Tailscale right now`, sub: 'It may be turned off, or its Tailscale may be down.', action: 'Try Again' };
    case 'beluga_stopped':
      return { label: 'Beluga stopped', title: `Beluga isn’t running on ${name}`, sub: 'The computer answers, but Beluga there is stopped or still starting.', action: 'Try Again' };
    case 'unknown':
      return { label: 'Can’t reach', title: `Can’t reach ${name}`, sub: 'Beluga keeps trying.', action: 'Try Again' };
  }
}

/** One line for a tooltip or a disabled button: why it can't be reached, or that it's linking again. */
export function awayLine(f: { readonly name: string; readonly away?: FactoryAway | undefined; readonly reconnecting?: boolean | undefined }, here: string): string {
  if (f.away) return awayWords(f.away, f.name, here).title;
  return f.reconnecting ? `Reconnecting to ${f.name}…` : `${f.name} is offline`;
}
