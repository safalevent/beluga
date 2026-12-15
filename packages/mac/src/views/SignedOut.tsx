import { useState } from 'react';
import type { AccountView } from '@beluga/account/views.js';
import { Icon } from '../components/Icon.js';
import { Avatar, Button } from '../components/ui.js';
import { NO_PASSWORD, useSignInWithFile } from '../dialogs/AccountSettings.js';
import { takeAccount, useAccount, whenWords } from '../lib/account.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import s from './signed-out.module.css';

/**
 * Signed out (BLG-1346): the window shows the accounts kept on this computer to pick, Sign In with
 * a File…, and Start a New Account. Your projects and running work wait behind it, untouched.
 */
export function SignedOut() {
  const { client } = useBeluga();
  const account = useAccount(client);
  const file = useSignInWithFile();
  const [busy, setBusy] = useState<string>();
  if (!account || account.signedIn) return null;
  const run = async (key: string, work: () => Promise<unknown>, said: (done: unknown) => string): Promise<void> => {
    setBusy(key);
    try {
      const done = await work();
      takeAccount(done);
      toast(client, said(done), 'success');
    } catch (err) {
      toast(client, err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(undefined);
    }
  };
  const signIn = (a: AccountView): Promise<void> => run(a.peerId, () => client.api.account.signIn({ peerId: a.peerId }), () => `Signed in as ${a.name}.`);
  const startNew = (): Promise<void> => run('new', () => client.api.account.startNew(), () => 'Started a new account. Add friends to begin.');
  return (
    <div className={s.screen} role="dialog" aria-label="Signed out" data-signed-out="">
      <div className={s.panel}>
        <div className={s.head}>
          <Icon name="person" size={22} />
          <h1 className={s.title}>Signed out</h1>
        </div>
        <p className={s.lead}>Pick an account kept on {thisComputer()}, or sign in with an account file. Your projects and running work are still here.</p>
        {account.accounts.length ? (
          <ul className={s.list} aria-label="Accounts on this computer">
            {account.accounts.map((a, i) => (
              <li key={a.peerId} className={s.item}>
                <Avatar name={a.name} id={a.peerId} size={32} />
                <div className={s.itemText}>
                  <div className={s.itemName}>{a.name}</div>
                  <div className={s.itemDetail}>Last used {whenWords(a.lastUsed)}</div>
                </div>
                {/* One main action: the account used last. */}
                <Button variant={i === 0 ? 'primary' : 'plain'} disabled={busy !== undefined} onClick={() => void signIn(a)}>
                  {busy === a.peerId ? 'Signing In…' : 'Sign In'}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className={s.actions}>
          <Button icon="key" disabled={busy !== undefined} onClick={() => void file.start()}>
            Sign In with a File…
          </Button>
          <Button variant="quiet" icon="plus" disabled={busy !== undefined} onClick={() => void startNew()}>
            {busy === 'new' ? 'Starting…' : 'Start a New Account'}
          </Button>
        </div>
        <p className={s.note}>{NO_PASSWORD}</p>
      </div>
      {file.sheet}
    </div>
  );
}
