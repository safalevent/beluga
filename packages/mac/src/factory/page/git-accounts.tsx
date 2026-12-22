import { useEffect, useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { copyText } from '../../lib/copy.js';
import { openExternal } from '../../lib/system.js';
import { useFactoryCall } from './use-factory-call.js';
import s from '../../dialogs/settings.module.css';
import c from '../../machines/machines.module.css';
import f from '../join/factory.module.css';

/**
 * Your git on a factory (BLG-1746): your GitHub sign-in there, which pushes your work, and the name
 * on your commits. An older factory doesn't say, and shows neither.
 */

/** Sign in with GitHub's own page: its code is shown to copy, and the factory says when it's done. */
export function useGitHubSignIn(factory: FactoryView): { readonly code: string | undefined; readonly busy: boolean; readonly start: () => void; readonly open: () => void } {
  const call = useFactoryCall();
  const [link, setLink] = useState<{ readonly url: string; readonly code?: string }>();
  const [busy, setBusy] = useState(false);
  const signedIn = factory.you.git?.github ?? false;
  useEffect(() => {
    if (signedIn) setLink(undefined);
  }, [signedIn]);
  const start = (): void => {
    setBusy(true);
    void call('factory.github.signIn', [factory.id]).then((v) => {
      setBusy(false);
      const got = v as { readonly url?: string; readonly code?: string } | undefined;
      if (got?.url) setLink({ url: got.url, ...(got.code ? { code: got.code } : {}) });
    });
  };
  const open = (): void => {
    if (!link) return;
    if (link.code) void copyText(link.code);
    void openExternal(link.url);
  };
  return { code: link ? (link.code ?? '') : undefined, busy, start, open };
}

export function GitAccounts({ factory }: { readonly factory: FactoryView }) {
  const git = factory.you.git;
  if (!git) return null;
  return (
    <div role="group" aria-label="GitHub and commits">
      <GitHubRow factory={factory} signedIn={git.github} />
      <CommitName factory={factory} name={git.name} email={git.email} />
    </div>
  );
}

function GitHubRow({ factory, signedIn }: { readonly factory: FactoryView; readonly signedIn: boolean }) {
  const call = useFactoryCall();
  const signIn = useGitHubSignIn(factory);
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className={f.signIn} data-account-row="mine:github">
      <div className={c.addRow}>
        <Icon name="branch" size={16} />
        <span className={c.grow}>
          My sign-in there · GitHub<span className={c.kind}> · {signedIn ? 'Signed in' : 'Not signed in'}</span>
        </span>
        {signedIn ? (
          <Button size="small" onClick={() => setSigningOut(true)}>
            Sign Out…
          </Button>
        ) : signIn.code === undefined ? (
          <Button size="small" disabled={signIn.busy} onClick={signIn.start}>
            {signIn.busy ? 'Getting a Code…' : 'Sign In…'}
          </Button>
        ) : null}
      </div>
      {!signedIn && signIn.code !== undefined ? <GitHubCode code={signIn.code} open={signIn.open} /> : null}
      {signingOut ? (
        <Alert
          title={`Sign out of GitHub on ${factory.name}?`}
          message={`Your GitHub sign-in is deleted from ${factory.name}. Your work there can’t push until you sign in again.`}
          tone="danger"
          confirm={{ label: 'Sign Out', destructive: true, onClick: () => (setSigningOut(false), void call('factory.github.signOut', [factory.id], `Signed out of GitHub on ${factory.name}.`)) }}
          onCancel={() => setSigningOut(false)}
        />
      ) : null}
    </div>
  );
}

/** The code to type on GitHub's page. */
export function GitHubCode({ code, open }: { readonly code: string; readonly open: () => void }) {
  return (
    <div className={c.addRow} role="status">
      <span className={c.grow}>
        {code ? (
          <>
            Type <b>{code}</b> on GitHub’s page
          </>
        ) : (
          'Finish on GitHub’s page'
        )}
      </span>
      <Button size="small" variant="primary" onClick={open}>
        {code ? 'Copy Code and Open GitHub' : 'Open GitHub'}
      </Button>
    </div>
  );
}

function CommitName({ factory, name, email }: { readonly factory: FactoryView; readonly name: string | undefined; readonly email: string | undefined }) {
  const call = useFactoryCall();
  const [edit, setEdit] = useState<{ readonly name: string; readonly email: string }>();
  const [busy, setBusy] = useState(false);
  const save = (): void => {
    if (!edit) return;
    setBusy(true);
    void call('factory.git.identity', [factory.id, { name: edit.name.trim(), email: edit.email.trim() }], 'Your commits there carry this name now.').then((ok) => {
      setBusy(false);
      if (ok !== undefined) setEdit(undefined);
    });
  };
  return (
    <div className={f.signIn} data-account-row="mine:commits">
      <div className={c.addRow}>
        <Icon name="pencil" size={16} />
        <span className={c.grow}>
          Name on my commits<span className={c.kind}> · {name ? `${name} <${email}>` : 'Not set'}</span>
        </span>
        {edit ? null : (
          <Button size="small" onClick={() => setEdit({ name: name ?? '', email: email ?? '' })}>
            {name ? 'Change…' : 'Set…'}
          </Button>
        )}
      </div>
      {edit ? (
        <form
          className={c.addRow}
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <input className={s.text} aria-label="Name" placeholder="Name" value={edit.name} disabled={busy} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          <input className={s.text} aria-label="Email" type="email" placeholder="Email" value={edit.email} disabled={busy} onChange={(e) => setEdit({ ...edit, email: e.target.value })} />
          <Button size="small" onClick={() => setEdit(undefined)}>
            Cancel
          </Button>
          <Button size="small" variant="primary" type="submit" disabled={busy || !edit.name.trim() || !edit.email.includes('@')}>
            Save
          </Button>
        </form>
      ) : null}
    </div>
  );
}
