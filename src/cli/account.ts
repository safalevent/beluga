import path from 'node:path';
import type { AccountStatus, AccountView, SignedIn } from '../account/views.js';
import type { SocketClient } from '../ipc/socket-client.js';
import { type Exit, type Io, ago, errorText } from './io.js';

/**
 * `beluga account` (BLG-1348): save your account to a file, sign in (an account kept here, or a
 * file), sign out, list and switch, on a server, Linux or Windows as on a Mac. A passphrase is only
 * ever read from this terminal with echo off: never from an argument or the environment, and never
 * printed or logged. A file path is taken as typed (relative to here), never guessed or given an
 * extension.
 */

/** What `beluga account` needs from the daemon (account.*), and the terminal's hidden line. */
export interface AccountLink {
  status(): Promise<AccountStatus>;
  save(file: string, passphrase?: string): Promise<{ path: string; status: AccountStatus }>;
  signOut(): Promise<AccountStatus>;
  signIn(from: { peerId: string } | { path: string; passphrase?: string }): Promise<SignedIn>;
  switchTo(peerId: string): Promise<SignedIn>;
}

export const accountLinkOf = (client: SocketClient): AccountLink => ({
  status: () => client.call('account.status') as Promise<AccountStatus>,
  save: (file, passphrase) => client.call('account.save', file, passphrase) as Promise<{ path: string; status: AccountStatus }>,
  signOut: () => client.call('account.signOut') as Promise<AccountStatus>,
  signIn: (from) => client.call('account.signIn', from) as Promise<SignedIn>,
  switchTo: (peerId) => client.call('account.switch', peerId) as Promise<SignedIn>,
});

/** A line typed with echo off (prompt.ts). */
export type Secret = (question: string) => Promise<string>;

const NO_PASSWORD = 'There is no password: your account file is your key, and anyone who has it is you. Keep it somewhere safe.';

/** `beluga account` / `beluga account list`: who is signed in here, and the accounts kept here. */
export async function listAccounts(link: AccountLink, io: Io, now = Date.now()): Promise<Exit> {
  const st = await link.status();
  const out: string[] = [st.signedIn ? `Signed in as ${st.name ?? 'you'}${st.saved ? `, account file saved ${ago(now - st.saved)} ago` : ', never saved to an account file'}.` : 'Signed out.'];
  const others = st.accounts.filter((a) => !a.active);
  if (others.length) out.push('', 'Kept on this computer:', ...others.map((a) => `  ${a.name}  last used ${ago(now - a.lastUsed)} ago  (${a.peerId.slice(0, 8)})`));
  out.push('', st.signedIn ? 'Save it with `beluga account save <file>`; switch with `beluga account switch <name>`.' : 'Sign in with `beluga account sign-in <name>` or `beluga account sign-in --file <file>`.');
  io.out(`${out.join('\n')}\n`);
  return 0;
}

/** `beluga account save <file> [--passphrase]`: the passphrase asked twice, with echo off. */
export async function saveAccount(link: AccountLink, file: string | undefined, opts: { passphrase: boolean; secret: Secret; cwd?: string }, io: Io): Promise<Exit> {
  if (!file) {
    io.err('Say where to save it: `beluga account save <file>`.\n');
    return 2;
  }
  let passphrase: string | undefined;
  if (opts.passphrase) {
    passphrase = await opts.secret('Passphrase (it can’t be recovered): ');
    if (!passphrase) {
      io.err('No passphrase typed: nothing was saved.\n');
      return 1;
    }
    if ((await opts.secret('The same passphrase again: ')) !== passphrase) {
      io.err('The two passphrases differ: nothing was saved.\n');
      return 1;
    }
  }
  try {
    const done = await link.save(path.resolve(opts.cwd ?? process.cwd(), file), passphrase);
    io.out(`Saved your account to ${done.path}${passphrase ? ', locked with your passphrase' : ''}.\n${NO_PASSWORD}\n`);
    return 0;
  } catch (err) {
    io.err(`${errorText(err)}\n`);
    return 1;
  }
}

/** `beluga account sign-out`: says what stays, and warns when no file was ever saved. */
export async function signOut(link: AccountLink, io: Io): Promise<Exit> {
  const before = await link.status();
  if (!before.signedIn) {
    io.out('Already signed out.\n');
    return 0;
  }
  if (!before.saved) io.err('You never saved an account file: without one, you can sign in again only on this computer. (`beluga account save <file>` first.)\n');
  await link.signOut();
  io.out(`Signed out of ${before.name ?? 'your account'}. It is kept on this computer, with your projects and running work: \`beluga account sign-in ${quoteName(before.name ?? '')}\` brings it back.\n`);
  return 0;
}

/** `beluga account sign-in <name>` or `--file <file>`: a locked file asks for its passphrase, with echo off. */
export async function signIn(link: AccountLink, target: { name?: string; file?: string }, opts: { secret: Secret; cwd?: string }, io: Io): Promise<Exit> {
  try {
    if (target.file) {
      const file = path.resolve(opts.cwd ?? process.cwd(), target.file);
      let done: SignedIn;
      try {
        done = await link.signIn({ path: file });
      } catch (err) {
        if (!/locked with a passphrase/i.test(errorText(err))) throw err;
        const passphrase = await opts.secret('Passphrase: ');
        done = await link.signIn({ path: file, passphrase });
      }
      io.out(signedInWords(done));
      return 0;
    }
    const account = pick((await link.status()).accounts, target.name);
    io.out(signedInWords(await link.signIn({ peerId: account.peerId })));
    return 0;
  } catch (err) {
    io.err(`${errorText(err)}\n`);
    return 1;
  }
}

/** `beluga account switch <name>`. */
export async function switchAccount(link: AccountLink, name: string | undefined, io: Io): Promise<Exit> {
  try {
    const account = pick((await link.status()).accounts.filter((a) => !a.active), name);
    const done = await link.switchTo(account.peerId);
    io.out(`Switched to ${done.name ?? account.name}.\n`);
    return 0;
  } catch (err) {
    io.err(`${errorText(err)}\n`);
    return 1;
  }
}

function signedInWords(done: SignedIn): string {
  if (done.from === 'already') return `Already signed in as ${done.name ?? 'you'}.\n`;
  return `Signed in as ${done.name ?? 'you'}${done.from === 'file' ? ' with the account file' : ''}.${done.said ? ` ${done.said}` : ''}\n`;
}

/** An account by its name (any case) or the start of its id; refused when none or several match. */
function pick(accounts: readonly AccountView[], name: string | undefined): AccountView {
  if (!name) throw new Error(`Name the account: ${accounts.map((a) => a.name).join(', ') || 'none are kept here'}.`);
  const want = name.trim().toLowerCase();
  const found = accounts.filter((a) => a.name.toLowerCase() === want || (want.length >= 4 && a.peerId.toLowerCase().startsWith(want)));
  if (found.length === 1) return found[0]!;
  if (found.length > 1) throw new Error(`More than one account is called ${name}: use the start of its id (\`beluga account list\`).`);
  throw new Error(`No account called ${name} is kept here. ${accounts.length ? `There is ${accounts.map((a) => a.name).join(', ')}.` : ''}`.trim());
}

const quoteName = (name: string): string => (/^[\w.-]+$/.test(name) ? name : `"${name.replace(/"/g, '\\"')}"`);
