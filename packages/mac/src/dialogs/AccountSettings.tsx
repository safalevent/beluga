import { type ReactElement, useState } from 'react';
import { type AccountStatus, type AccountView, type SignedIn, passphraseStrength } from '@beluga/account/views.js';
import { Field, FormSheet, TextInput } from '../components/FormSheet.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Avatar, Button, IconButton } from '../components/ui.js';
import { asksPassphrase, chooseOpenPath, chooseSavePath, refreshAccount, takeAccount, useAccount, whenWords } from '../lib/account.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import { NameRow, PictureRow } from './ProfileRows.js';
import { Group, Row } from './settings-controls.js';
import s from './settings.module.css';

/**
 * Settings › Account (BLG-1346): who you are, with Save My Account… as the one main action; the
 * other accounts kept on this computer with Switch; Sign Out… and Forget This Account… behind •••.
 * There is no password anywhere: your account file is your key.
 */

/** The words every account sheet keeps: no password, the file is the key. */
export const NO_PASSWORD = 'There is no password. Your account file is your key: anyone who has it is you. Keep it somewhere safe.';

type Sheet = { kind: 'save' } | { kind: 'signOut' } | { kind: 'forget'; account: AccountView };

export function AccountSettings() {
  const { client } = useBeluga();
  const account = useAccount(client);
  const [sheet, setSheet] = useState<Sheet>();
  const you = (
    <Group title="You">
      <NameRow />
      <PictureRow />
    </Group>
  );
  if (!account)
    return (
      <>
        {you}
        <Group title="Your account">
          <Row label="Your account" detail="Accounts are kept by the Beluga app on this computer." />
        </Group>
      </>
    );
  const me = account.accounts.find((a) => a.active);
  const others = account.accounts.filter((a) => !a.active);
  const menu: ActionItem[] = [
    { label: 'Sign Out…', icon: 'power', onSelect: () => setSheet({ kind: 'signOut' }) },
    ...(me ? [{ label: 'Forget This Account…', icon: 'trash' as const, danger: true, separate: true, onSelect: () => setSheet({ kind: 'forget', account: me }) }] : []),
  ];
  return (
    <>
      {you}
      <Group title="Your account">
        <Row
          name
          label={account.name ?? me?.name ?? 'You'}
          detail={`Signed in on ${thisComputer()}. ${account.saved ? `Account file saved ${whenWords(account.saved)}.` : 'Never saved to an account file.'} ${NO_PASSWORD}`}
        >
          <Avatar name={account.name ?? 'You'} id={account.peerId ?? 'you'} size={26} />
          <Button variant="primary" icon="download" onClick={() => setSheet({ kind: 'save' })}>
            Save My Account…
          </Button>
          <ActionsDropdown items={menu}>
            <IconButton icon="more" label="More for your account" />
          </ActionsDropdown>
        </Row>
      </Group>
      <Group title="Accounts on this computer">
        {others.length ? (
          others.map((a) => <OtherAccount key={a.peerId} account={a} onForget={() => setSheet({ kind: 'forget', account: a })} />)
        ) : (
          <Row label="No other accounts" detail="Sign out, then sign in with another account file." />
        )}
      </Group>
      {sheet?.kind === 'save' ? <SaveAccountSheet name={account.name ?? 'My account'} onDone={() => setSheet(undefined)} /> : null}
      {sheet?.kind === 'signOut' ? <SignOutSheet account={account} onSave={() => setSheet({ kind: 'save' })} onDone={() => setSheet(undefined)} /> : null}
      {sheet?.kind === 'forget' ? <ForgetSheet account={sheet.account} signedIn={sheet.account.active} onDone={() => setSheet(undefined)} /> : null}
    </>
  );
}

function OtherAccount({ account, onForget }: { readonly account: AccountView; readonly onForget: () => void }) {
  const { client } = useBeluga();
  const [busy, setBusy] = useState(false);
  const switchTo = async (): Promise<void> => {
    setBusy(true);
    try {
      takeAccount(await client.api.account.switch(account.peerId));
      toast(client, `Switched to ${account.name}.`, 'success');
    } catch (err) {
      toast(client, `Couldn't switch to ${account.name}: ${words(err)}`, 'error');
      void refreshAccount(client);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row name label={account.name} detail={`Last used ${whenWords(account.lastUsed)}.${account.saved ? '' : ' Never saved to an account file.'}`}>
      <Avatar name={account.name} id={account.peerId} size={22} />
      <Button size="small" disabled={busy} onClick={() => void switchTo()}>
        {busy ? 'Switching…' : 'Switch'}
      </Button>
      <ActionsDropdown items={[{ label: 'Forget This Account…', icon: 'trash', danger: true, onSelect: onForget }]}>
        <IconButton icon="more" label={`More for ${account.name}`} />
      </ActionsDropdown>
    </Row>
  );
}

/** Save My Account: the no-password words, an optional passphrase with its strength, then the Save panel. */
export function SaveAccountSheet({ name, onDone }: { readonly name: string; readonly onDone: () => void }) {
  const { client } = useBeluga();
  const [passphrase, setPassphrase] = useState('');
  const strength = passphraseStrength(passphrase);
  const save = async (): Promise<string | void> => {
    const where = await chooseSavePath(name);
    if (!where) return;
    const done = (await client.api.account.save(where, passphrase || undefined)) as { path: string; status: AccountStatus };
    takeAccount(done.status);
    toast(client, `Saved your account to ${done.path}.`, 'success');
    onDone();
  };
  return (
    <FormSheet title="Save My Account" icon="key" intro={NO_PASSWORD} submitLabel="Save…" onSubmit={save} onCancel={onDone}>
      <Field label="Passphrase (optional)" hint={<span data-strength={strength.level}>{strength.words}</span>}>
        <TextInput type="password" value={passphrase} onChange={setPassphrase} placeholder="Four or more words" autoComplete="new-password" aria-label="Passphrase" />
      </Field>
      <p className={s.sheetNote}>A passphrase locks the file. It can’t be recovered: forget it, and the file can’t be opened.</p>
    </FormSheet>
  );
}

/** Sign Out: what leaves this window, what stays on this computer, and a file first when none was ever saved. */
function SignOutSheet({ account, onSave, onDone }: { readonly account: AccountStatus; readonly onSave: () => void; readonly onDone: () => void }) {
  const { client, ui } = useBeluga();
  const signOut = async (): Promise<void> => {
    takeAccount(await client.api.account.signOut());
    toast(client, `Signed out. Your account is kept on ${thisComputer()}.`, 'success');
    onDone();
    // The signed-out screen is what's next: Settings steps aside for it.
    ui.patch({ settings: undefined });
  };
  return (
    <FormSheet
      title={`Sign Out of ${account.name ?? 'Your Account'}?`}
      icon="power"
      intro={NO_PASSWORD}
      submitLabel="Sign Out"
      onSubmit={signOut}
      onCancel={onDone}
      footer={
        account.saved ? undefined : (
          <Button variant="quiet" icon="download" onClick={onSave}>
            Save My Account First…
          </Button>
        )
      }
    >
      <p className={s.sheetNote}>
        <strong>Leaves this window:</strong> your friends and your chats with them, your trust levels, your computers and phones, and your name.
      </p>
      <p className={s.sheetNote}>
        <strong>Stays on {thisComputer()}:</strong> your projects, worktrees, board and plans. Work that is running goes on. Your account is kept here too, and comes back when you sign in.
      </p>
      {account.saved ? null : <p className={s.sheetWarn}>You never saved an account file. Without one, you can sign in again only on {thisComputer()}.</p>}
    </FormSheet>
  );
}

function ForgetSheet({ account, signedIn, onDone }: { readonly account: AccountView; readonly signedIn: boolean; readonly onDone: () => void }) {
  const { client, ui } = useBeluga();
  const forget = async (): Promise<void> => {
    if (signedIn) await client.api.account.signOut();
    takeAccount(await client.api.account.forget(account.peerId));
    toast(client, `Forgot ${account.name} on ${thisComputer()}.`, 'success');
    onDone();
    if (signedIn) ui.patch({ settings: undefined });
  };
  return (
    <FormSheet title={`Forget ${account.name}?`} icon="trash" destructive submitLabel="Forget" onSubmit={forget} onCancel={onDone} intro={`${signedIn ? 'You are signed out, then ' : ''}its friends, chats and devices are removed from ${thisComputer()}.`}>
      <p className={s.sheetWarn}>{account.saved ? 'To use it again, sign in with its account file.' : 'It was never saved to an account file: once forgotten, it can’t come back.'}</p>
    </FormSheet>
  );
}

/** Sign in with a file: the Open panel, then the passphrase when the file is locked. Says what it did. */
export function useSignInWithFile(onSignedIn?: () => void): { readonly start: () => Promise<void>; readonly sheet: ReactElement | null } {
  const { client } = useBeluga();
  const [locked, setLocked] = useState<{ path: string; error?: string }>();
  const finish = (done: unknown): void => {
    takeAccount(done);
    const { name, said } = done as SignedIn;
    toast(client, `${name ? `Signed in as ${name}.` : 'Signed in.'}${said ? ` ${said}` : ''}`, 'success');
    onSignedIn?.();
  };
  const start = async (): Promise<void> => {
    const path = await chooseOpenPath();
    if (!path) return;
    try {
      finish(await client.api.account.signIn({ path }));
    } catch (err) {
      if (asksPassphrase(words(err))) setLocked({ path });
      else toast(client, words(err), 'error');
    }
  };
  const sheet = locked ? <PassphraseSheet path={locked.path} onDone={(done) => (done ? finish(done) : undefined, setLocked(undefined))} /> : null;
  return { start, sheet };
}

function PassphraseSheet({ path, onDone }: { readonly path: string; readonly onDone: (done?: unknown) => void }) {
  const { client } = useBeluga();
  const [passphrase, setPassphrase] = useState('');
  const open = async (): Promise<void> => onDone(await client.api.account.signIn({ path, passphrase }));
  return (
    <FormSheet title="Enter the Passphrase" icon="lock" intro="This account file is locked with a passphrase." submitLabel="Sign In" canSubmit={passphrase.length > 0} onSubmit={open} onCancel={() => onDone()}>
      <Field label="Passphrase">
        <TextInput type="password" value={passphrase} onChange={setPassphrase} autoComplete="current-password" aria-label="Passphrase" />
      </Field>
    </FormSheet>
  );
}

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');
