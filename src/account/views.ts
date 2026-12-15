/**
 * What the screens see of your account (BLG-1346): who you are here, and the accounts kept on this
 * device. Browser-safe: types and plain words only, shared by the daemon and the Mac app.
 */

export interface AccountView {
  readonly peerId: string;
  readonly name: string;
  readonly lastUsed: number;
  readonly saved?: number;
  readonly active: boolean;
}

export interface AccountStatus {
  readonly signedIn: boolean;
  /** Who you are, signed in. */
  readonly peerId?: string;
  readonly name?: string;
  /** When an account file of you was last saved; none: never (Sign Out asks to save one first). */
  readonly saved?: number;
  /** The accounts kept on this device, most recent first. */
  readonly accounts: readonly AccountView[];
}

export interface SignedIn extends AccountStatus {
  /** Where the account came from: kept on this device, the file, or it was signed in already. */
  readonly from: 'kept' | 'file' | 'already';
  /** From a file (BLG-1347): this device runs your account, or it is one more device of yours. */
  readonly placed?: { readonly kind: 'holder' } | { readonly kind: 'peer'; readonly holder: { readonly id: string; readonly name: string } };
  /** What signing in did, in plain words. */
  readonly said?: string;
}

export type PassphraseStrength = 'none' | 'weak' | 'fair' | 'strong';

/**
 * How strong a passphrase is, in plain words. Length counts most (a few random words beat a short
 * mix of symbols); a single repeated character or a common pattern counts as weak.
 */
export function passphraseStrength(passphrase: string): { readonly level: PassphraseStrength; readonly words: string } {
  const p = passphrase.normalize('NFC');
  if (!p) return { level: 'none', words: 'No passphrase: anyone who has the file can sign in as you.' };
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9\s]/, /\s/].filter((r) => r.test(p)).length;
  const words = p.trim().split(/\s+/).filter((w) => w.length >= 3).length;
  const boring = /^(.)\1*$/.test(p) || /^(password|passphrase|beluga|123456|qwerty)/i.test(p);
  const score = boring ? 0 : p.length + kinds * 3 + (words >= 4 ? 10 : 0);
  if (score < 16) return { level: 'weak', words: 'Weak: easy to guess. Use four or more words, or something longer.' };
  if (score < 26) return { level: 'fair', words: 'Fair: better with another word or two.' };
  return { level: 'strong', words: 'Strong: hard to guess. Write it down somewhere safe: it can’t be recovered.' };
}
