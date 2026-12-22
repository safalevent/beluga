import { useState } from 'react';
import type { AccountSide, FactoryAgent, FactoryView, SignInTarget } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { useBeluga } from '../../lib/beluga.js';
import { openExternal } from '../../lib/system.js';
import { accountLine, accountsOf } from '../item/account-model.js';
import { GitAccounts } from './git-accounts.js';
import { refreshFactories } from '../join/factories.js';
import s from '../../dialogs/settings.module.css';
import c from '../../machines/machines.module.css';
import f from '../join/factory.module.css';

/**
 * A factory's Accounts, in one place (BLG-1647): per agent, your own sign-in there ("My sign-in
 * there") and the factory's own, each with the account's name, Sign In and Sign Out. The factory's
 * own can be changed by its admins only, after they confirm it (the daemon asks: factory.signIn.start).
 */

const AGENTS: Readonly<Record<FactoryAgent, { readonly label: string; readonly icon: IconName }>> = {
  claude: { label: 'Claude', icon: 'claudeCode' },
  codex: { label: 'Codex', icon: 'codex' },
  opencode: { label: 'OpenCode', icon: 'opencode' },
};

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

/** Both accounts for each agent; `only: 'mine'` (joining) lists your own sign-ins alone. */
export function FactoryAccounts({ factory, only }: { readonly factory: FactoryView; readonly only?: 'mine' }) {
  const admin = factory.you.role === 'admin';
  return (
    <div className={f.signIns} data-factory-accounts-section={factory.id}>
      {accountsOf(factory).map((a) => (
        <div key={a.agent} role="group" aria-label={AGENTS[a.agent].label}>
          <AccountRow factory={factory} agent={a.agent} target="mine" side={a.mine} />
          {only ? null : <AccountRow factory={factory} agent={a.agent} target="factory" side={a.factory} admin={admin} />}
        </div>
      ))}
      <GitAccounts factory={factory} />
    </div>
  );
}

/** What factory.signIn.start answers: a link (and a code), or, for the factory's own, the confirm to ask for first. */
interface Started {
  readonly url?: string;
  readonly link?: string;
  readonly confirm?: string;
  readonly words?: string;
}

function AccountRow({ factory, agent, target, side, admin }: { readonly factory: FactoryView; readonly agent: FactoryAgent; readonly target: SignInTarget; readonly side: AccountSide | undefined; readonly admin?: boolean }) {
  const { home: client } = useBeluga();
  const [pasting, setPasting] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [confirming, setConfirming] = useState<{ readonly confirm: string; readonly words: string }>();
  const [signingOut, setSigningOut] = useState(false);
  const { label, icon } = AGENTS[agent];
  const mine = target === 'mine';
  const signedIn = Boolean(side) && side?.signedIn !== false;
  // The factory's own: only its admins change it; everyone sees whose it is.
  const mayChange = mine || Boolean(admin);
  const title = mine ? `My sign-in there · ${label}` : `The factory’s own · ${label}`;

  const settle = (p: Promise<unknown>, after?: (v: unknown) => void): void => {
    setBusy(true);
    setSaid(undefined);
    void p.then(
      async (v) => {
        after?.(v);
        await refreshFactories(client);
        setBusy(false);
      },
      (err: unknown) => {
        setBusy(false);
        setSaid(words(err));
      },
    );
  };
  const opened = (v: unknown): void => {
    const r = (v ?? {}) as Started;
    if (r.confirm && r.words) return setConfirming({ confirm: r.confirm, words: r.words });
    const link = r.link ?? r.url;
    if (typeof link === 'string') {
      void openExternal(link);
      setPasting(true);
    }
  };
  const start = (confirm?: string): void => settle(client.call('factory.signIn.start', factory.id, agent, target, ...(confirm ? [confirm] : [])), opened);
  const paste = (): void =>
    settle(client.call('factory.signIn.paste', factory.id, agent, code.trim(), target), () => {
      setPasting(false);
      setCode('');
    });
  const signOut = (): void => {
    setSigningOut(false);
    settle(client.call('factory.signIn.remove', factory.id, agent, target));
  };

  return (
    <div className={f.signIn} data-account-row={`${target}:${agent}`}>
      <div className={c.addRow}>
        <Icon name={mine ? icon : 'factory'} size={16} />
        <span className={c.grow}>
          {title}
          <span className={c.kind}> · {mine && !side ? 'Not signed in' : accountLine(side)}</span>
        </span>
        {!mayChange ? null : signedIn ? (
          <Button size="small" disabled={busy} onClick={() => setSigningOut(true)}>
            {busy ? 'Signing Out…' : 'Sign Out…'}
          </Button>
        ) : (
          <Button size="small" disabled={busy} onClick={() => start()}>
            {busy && !pasting ? 'Opening…' : 'Sign In…'}
          </Button>
        )}
      </div>
      {pasting && !signedIn ? (
        <div className={c.addRow}>
          <input className={`${s.text} ${c.codeInput}`} aria-label={`The code ${label} gave`} placeholder="Paste the code the page gives" value={code} disabled={busy} onChange={(e) => setCode(e.target.value)} />
          <Button size="small" variant="primary" disabled={busy || !code.trim()} onClick={paste}>
            Sign In
          </Button>
        </div>
      ) : null}
      {said ? (
        <div className={c.joinHint} role="alert">
          {said}
        </div>
      ) : null}
      {confirming ? (
        <Alert
          title={`Sign in the factory’s own ${label}?`}
          message={confirming.words}
          confirm={{ label: 'Sign In There', onClick: () => (setConfirming(undefined), start(confirming.confirm)) }}
          onCancel={() => setConfirming(undefined)}
        />
      ) : null}
      {signingOut ? (
        <Alert
          title={mine ? `Sign out of your ${label} on ${factory.name}?` : `Sign out of the factory’s own ${label}?`}
          message={
            mine
              ? `Your ${label} sign-in is deleted from ${factory.name}. Your work there that runs with it waits until you sign in again or pick another account.`
              : `${side?.account ? `${side.account} is signed out` : 'It’s signed out'} on ${factory.name}. Everyone’s work there that runs with it waits until an admin signs it in again or they pick another account.`
          }
          tone="danger"
          confirm={{ label: 'Sign Out', destructive: true, onClick: signOut }}
          onCancel={() => setSigningOut(false)}
        />
      ) : null}
    </div>
  );
}
