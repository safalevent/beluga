import { z } from 'zod';

/**
 * The address webhook whales are reached at (docs/sentinel.md §1, webhook): which way this computer
 * uses, and what the page says about each. One choice per computer, never synced. Browser-safe.
 */

/**
 * `quick`: a Cloudflare quick tunnel, which needs nothing and gets a new name each time.
 * `tailscale`: Tailscale Funnel. `ngrok`: a domain of your ngrok account. `own`: a named tunnel or a
 * reverse proxy you run yourself. All but `quick` keep their address.
 */
export const ADDRESS_KINDS = ['quick', 'tailscale', 'ngrok', 'own'] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];

/** The local port your own tunnel or proxy points at, unless you choose another. */
export const OWN_PORT = 7787;

const WRONG_ADDRESS = 'Give the public address as https://hooks.example.com';

/** An https address without a login, a query or a slash at its end; one copied with its /hook/… part loses that. */
export function cleanBase(text: string): string | undefined {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !u.hostname.includes('.')) return undefined;
  return `${u.origin}${u.pathname.replace(/\/hook(\/.*)?$/, '').replace(/\/+$/, '')}`;
}

const Base = z
  .string()
  .max(300)
  .transform((text, ctx) => {
    const base = cleanBase(text);
    if (base) return base;
    ctx.addIssue({ code: 'custom', message: WRONG_ADDRESS });
    return z.NEVER;
  });

export const AddressChoiceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('quick') }),
  z.object({ kind: z.literal('tailscale') }),
  z.object({ kind: z.literal('ngrok'), url: Base }),
  z.object({ kind: z.literal('own'), url: Base, port: z.number().int().min(1024).max(65_535) }),
]);
export type AddressChoice = z.output<typeof AddressChoiceSchema>;

export const QUICK: AddressChoice = { kind: 'quick' };
export const staysTheSame = (kind: AddressKind): boolean => kind !== 'quick';

/** What the page shows about the ways: the one in use, and whether Tailscale could be one here. */
export interface AddressWays {
  readonly choice: AddressChoice;
  /** This computer's name on the tailnet, or why Tailscale can't be used now, in words. */
  readonly tailscale: { readonly name?: string; readonly why?: string };
}
