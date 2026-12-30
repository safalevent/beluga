import { randomInt, timingSafeEqual } from 'node:crypto';

/**
 * The code that proves an account on Discord or Telegram is yours (docs/outside.md): shown on this
 * computer, sent to the bot from that account. It works once, for ten minutes, and a few wrong tries
 * end it, so nobody can go through them all.
 */

/** No letter or digit that looks like another. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LENGTH = 10;
export const CODE_MS = 10 * 60_000;
const WRONG_TRIES = 8;
const LOOKS = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`);

interface Open {
  readonly code: string;
  readonly until: number;
  readonly wrong: number;
}

export class OwnerCodes {
  private readonly open = new Map<string, Open>();

  constructor(private readonly now: () => number) {}

  /** A new code for `app`; the one before stops working. */
  make(app: string): { readonly code: string; readonly until: number } {
    const code = Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]!).join('');
    const until = this.now() + CODE_MS;
    this.open.set(app, { code, until, wrong: 0 });
    return { code, until };
  }

  waits(app: string): boolean {
    return (this.open.get(app)?.until ?? 0) > this.now();
  }

  end(app: string): void {
    this.open.delete(app);
  }

  /** `no-code`: the message isn't one, or none is open. */
  take(app: string, said: string): 'yours' | 'wrong' | 'no-code' {
    const code = said.replace(/^\/start\s+/, '').replace(/[\s-]/g, '').toUpperCase();
    const open = this.open.get(app);
    if (!LOOKS.test(code) || !open) return 'no-code';
    if (open.until <= this.now()) return this.open.delete(app), 'no-code';
    if (timingSafeEqual(Buffer.from(code), Buffer.from(open.code))) return this.open.delete(app), 'yours';
    if (open.wrong + 1 >= WRONG_TRIES) this.open.delete(app);
    else this.open.set(app, { ...open, wrong: open.wrong + 1 });
    return 'wrong';
  }
}
