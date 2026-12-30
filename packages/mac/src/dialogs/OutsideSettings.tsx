import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { CONNECTED_APPS, type ConnectedApp, type OutsideAppView, type OwnerCode, type RepoAnswer, type RepoChoice, WHALE_WORD } from '@beluga/core/outside/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { LINEAR_KEY_URL } from '@beluga/shared/tracker-keys.js';
import { OUTSIDE_NAMES } from '@beluga/shared/outside.js';
import { Icon } from '../components/Icon.js';
import { Button, Dot, cx } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { needsMe, outsideStatus, takeOpenAt } from '../lib/outside.js';
import { openSheet } from '../lib/sheets.js';
import { openExternal } from '../lib/system.js';
import { Group, Switch } from './settings-controls.js';
import s from './settings.module.css';
import k from './slack.module.css';
import o from './outside.module.css';

/**
 * Settings › Connections › Whales (docs/outside.md): the apps where a whale can answer, one row each;
 * a row opens to its few steps, or to what is connected. Tokens go in once and never come back.
 */

const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const errorText = (err: unknown): string => (err instanceof Error ? err.message.replace(/^Bad arguments for [\w.]+: /, '') : String(err));

const IS: Readonly<Record<ConnectedApp, string>> = {
  github: 'In comments on issues and pull requests',
  linear: 'In comments on issues',
  discord: 'In your server, or in a direct message',
  telegram: 'In a chat with it, or in your group',
};

export function OutsideSettings() {
  const view = useApp((st) => st.outside);
  const [open, setOpen] = useState<ConnectedApp | undefined>(takeOpenAt);
  return (
    <>
      <p className={k.lead}>Ask a whale something where the work is, and it answers there. What you write goes into its chat, but it can’t wake a sleeping whale. Other people get an answer only from what the whale found, and only when you let them.</p>
      <Group title="Where whales answer">
        {CONNECTED_APPS.map((app) => (
          <AppRow key={app} app={app} view={view[app]} open={open === app} onOpen={() => setOpen(open === app ? undefined : app)} />
        ))}
      </Group>
      <p className={o.foot}>Connect once: your other computers get it over your own encrypted channel, and whales answer while one of them is on. What you paste never shows again.</p>
    </>
  );
}

function AppRow({ app, view, open, onOpen }: { readonly app: ConnectedApp; readonly view: OutsideAppView; readonly open: boolean; readonly onOpen: () => void }) {
  const on = view.link !== 'off';
  const status = outsideStatus(app, view);
  return (
    <div className={o.app} data-outside-app={app}>
      <div className={s.row}>
        <span className={o.mark}>
          <Icon name={app} size={20} />
        </span>
        <div className={s.rowText}>
          <div className={s.rowLabel} translate="no">
            {OUTSIDE_NAMES[app]}
          </div>
          <div className={s.rowDetail}>
            {on ? (
              <span className={k.state}>
                <Dot tone={status.tone} />
                {status.words}
              </span>
            ) : (
              IS[app]
            )}
          </div>
        </div>
        <div className={s.control}>
          <Button size="small" variant="quiet" aria-expanded={open} onClick={onOpen}>
            {open ? 'Close' : on ? 'Details' : 'Set Up'}
          </Button>
        </div>
      </div>
      {open ? <div className={o.body}>{on ? <Connected app={app} view={view} /> : <SetUp app={app} />}</div> : null}
    </div>
  );
}

function Step({ children }: { readonly children: ReactNode }) {
  return <li className={o.step}>{children}</li>;
}

// ---- not connected

const TOKEN: Readonly<Record<Exclude<ConnectedApp, 'github'>, { readonly label: string; readonly hint: string }>> = {
  linear: { label: 'Linear API key', hint: 'Starts with lin_api_' },
  discord: { label: 'Discord bot token', hint: 'The token from the Bot page' },
  telegram: { label: 'Telegram bot token', hint: 'Like 123456789:AA…' },
};

function SetUp({ app }: { readonly app: ConnectedApp }) {
  const api = useApi();
  const { client } = useBeluga();
  const boardKey = useApp((st) => Object.values(st.board.sync ?? {}).some((x) => x.provider === 'linear'));
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const connect = async (key?: string): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const r = (await api.outside.connect(app, key)) as { ok: true; as: string } | { ok: false; error: string };
      if (r.ok) toast(client, `Connected to ${OUTSIDE_NAMES[app]} as ${r.as}`, 'success');
      else setError(r.error);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const submit = (ev: FormEvent): void => {
    ev.preventDefault();
    void connect(token.trim());
  };
  const problem = error ? <div className={k.error}>{error}</div> : null;

  if (app === 'github') {
    return (
      <>
        <ol className={o.steps}>
          <Step>Beluga uses the sign-in that the gh command has. If you never used it, run gh auth login in a terminal first.</Step>
          <Step>Connect, then pick the repositories. An answer is posted from your account, and its first line says which whale wrote it.</Step>
        </ol>
        {problem}
        <div className={o.bar}>
          <Button size="small" variant="primary" disabled={busy} onClick={() => void connect()}>
            {busy ? 'Connecting…' : 'Connect'}
          </Button>
        </div>
      </>
    );
  }
  const field = TOKEN[app];
  return (
    <form onSubmit={submit}>
      <ol className={o.steps}>
        {app === 'linear' ? (
          <>
            <Step>
              Make a personal API key in <Out href={LINEAR_KEY_URL}>Linear’s security settings</Out>.
            </Step>
            <Step>Paste it here. An answer is posted from your account, and its first line says which whale wrote it.</Step>
          </>
        ) : app === 'discord' ? (
          <>
            <Step>
              Make an application on <Out href="https://discord.com/developers/applications">Discord’s developer page</Out>. Its name is what people mention.
            </Step>
            <Step>On its Bot page, turn Public Bot off, click Reset Token, and copy the token.</Step>
            <Step>Paste it here. One bot is there for all your whales.</Step>
          </>
        ) : (
          <>
            <Step>
              Open <Out href="https://t.me/BotFather">BotFather</Out> in Telegram and send it /newbot. It asks for a name.
            </Step>
            <Step>Copy the token it gives you.</Step>
            <Step>Paste it here. One bot is there for all your whales.</Step>
          </>
        )}
      </ol>
      <input className={cx(s.text, o.token)} aria-label={field.label} type="password" autoComplete="off" spellCheck={false} placeholder={field.hint} value={token} onChange={(ev) => setToken(ev.target.value)} />
      {problem}
      <div className={o.bar}>
        {app === 'linear' && boardKey ? (
          <Button size="small" variant="quiet" disabled={busy} onClick={() => void connect()}>
            Use My Tasks Board’s Key
          </Button>
        ) : null}
        <Button size="small" variant="primary" type="submit" disabled={busy || !token.trim()}>
          {busy ? 'Connecting…' : 'Connect'}
        </Button>
      </div>
    </form>
  );
}

function Out({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  return (
    <button type="button" className={o.link} onClick={() => void openExternal(href)}>
      {children}
    </button>
  );
}

// ---- connected

function Connected({ app, view }: { readonly app: ConnectedApp; readonly view: OutsideAppView }) {
  const api = useApi();
  const { client } = useBeluga();
  const whale = useApp((st) => {
    const w = st.sentinel.items.find((x) => x.outside?.apps.includes(app)) ?? st.sentinel.items[0];
    return w ? botOf(w).name : 'Pearl';
  });
  const disconnect = (): void =>
    openSheet({
      kind: 'confirm',
      title: `Disconnect ${OUTSIDE_NAMES[app]}?`,
      message: app === 'github' ? 'Whales stop answering there. Your gh sign-in stays as it is.' : 'Whales stop answering there, and Beluga forgets what you pasted.',
      confirm: 'Disconnect',
      run: () => void api.outside.disconnect(app).catch((err: unknown) => toast(client, errorText(err), 'error')),
    });
  return (
    <>
      {app === 'github' ? <Repos view={view} /> : null}
      {app === 'discord' || app === 'telegram' ? <Me app={app} view={view} /> : null}
      <p className={o.how}>{howTo(app, view, whale)}</p>
      <div className={o.bar}>
        <span className={o.as}>{view.as ? `Connected as ${view.as}` : null}</span>
        {app === 'discord' && view.invite ? (
          <Button size="small" variant="quiet" icon="external" onClick={() => void openExternal(view.invite!)}>
            Add to a Server
          </Button>
        ) : null}
        <Button size="small" variant="quiet" tone="error" onClick={disconnect}>
          Disconnect
        </Button>
      </div>
    </>
  );
}

function howTo(app: ConnectedApp, view: OutsideAppView, whale: string): ReactNode {
  const code = (text: string): ReactNode => <code translate="no">{text}</code>;
  if (app === 'github' || app === 'linear') return <>Start a comment with {code(`${WHALE_WORD} ${whale}`)} and what you want to know. Beluga looks once a minute.</>;
  if (app === 'discord') return <>In a channel, write {code(`@${view.as} ${whale}`)} and what you want to know. In a direct message, the name is enough. After that you go on without it.</>;
  return <>In your chat with the bot, write {code(whale)} and what you want to know. In a group, write {code(`${WHALE_WORD}@${view.as} ${whale}`)}. After that, reply to its answers.</>;
}

/** Which account there is yours: a code from here, sent to the bot from that account. */
function Me({ app, view }: { readonly app: 'discord' | 'telegram'; readonly view: OutsideAppView }) {
  const api = useApi();
  const { client } = useBeluga();
  const [code, setCode] = useState<OwnerCode | undefined>(undefined);
  useEffect(() => {
    if (!code) return;
    const t = setTimeout(() => setCode(undefined), Math.max(0, code.until - Date.now()));
    return () => clearTimeout(t);
  }, [code]);
  // It arrived: the account is linked, and the code is used.
  useEffect(() => setCode(undefined), [view.me]);
  const get = async (): Promise<void> => {
    try {
      const c = (await api.outside.ownerCode(app)) as OwnerCode;
      setCode(c);
      if (c.link) void openExternal(c.link);
    } catch (err) {
      toast(client, errorText(err), 'error');
    }
  };
  const first = needsMe(app, view);
  return (
    <div className={o.part}>
      <div className={o.line}>
        <div className={s.rowText}>
          <div className={s.rowLabel}>{first ? 'Link your account' : `You are ${view.me}`}</div>
          <div className={s.rowDetail}>
            {first ? (app === 'telegram' ? 'Telegram opens with a code filled in. Tap Start there.' : 'Add the bot to your server first. Then send it a code from here, in a direct message.') : 'Only this account counts as you there.'}
          </div>
        </div>
        <Button size="small" variant={first && !code ? 'primary' : 'quiet'} onClick={() => void get()}>
          {code ? 'New Code' : first ? (app === 'telegram' ? 'Open Telegram' : 'Get a Code') : 'Change…'}
        </Button>
      </div>
      {code ? (
        <div className={o.code}>
          <code translate="no">{code.code}</code>
          <Button size="small" variant="quiet" icon="copy" onClick={() => void copyText(code.code).then(() => toast(client, 'Code copied', 'success'))}>
            Copy
          </Button>
          <span>Send it to {view.as} as a direct message. It works once, for ten minutes.</span>
        </div>
      ) : null}
    </div>
  );
}

function Repos({ view }: { readonly view: OutsideAppView }) {
  const api = useApi();
  const { client } = useBeluga();
  const [choices, setChoices] = useState<readonly RepoChoice[] | undefined>(undefined);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    let alive = true;
    (api.outside.repos() as Promise<readonly RepoChoice[]>).then(
      (list) => alive && setChoices(list),
      () => alive && setChoices([]),
    );
    return () => {
      alive = false;
    };
  }, [api]);
  const set = async (id: string, on: boolean, agreed?: boolean): Promise<void> => {
    setBusy(id);
    try {
      const r = (await api.outside.setRepo(id, on, agreed)) as RepoAnswer;
      if (r.ok) return;
      if ('public' in r) {
        openSheet({
          kind: 'confirm',
          icon: 'globe',
          title: `Let whales answer in ${r.name}?`,
          message: 'Anyone on the internet can read this repository. A whale answers there from your account, and what it says can be read by all. Only you and people who belong to the repository can ask.',
          confirm: 'Let Them Answer',
          run: () => void set(id, true, true),
        });
      } else toast(client, r.error, 'error');
    } catch (err) {
      toast(client, errorText(err), 'error');
    } finally {
      setBusy('');
    }
  };
  // A project that is gone from the list, and still listens, can be turned off.
  const gone = (view.repos ?? []).filter((r) => choices && !choices.some((c) => sameRepo(c.name, r.name))).map((r) => ({ projectId: r.name, project: r.name, name: r.name }));
  const list = [...(choices ?? []), ...gone];
  return (
    <div className={o.part}>
      <div className={s.rowLabel}>Repositories to listen in</div>
      {choices === undefined ? <div className={s.rowDetail}>Looking…</div> : null}
      {choices && !list.length ? <div className={s.rowDetail}>None of your projects is on GitHub.</div> : null}
      <ul className={o.repos}>
        {list.map((c) => {
          const on = view.repos?.find((r) => sameRepo(c.name, r.name));
          return (
            <li key={c.projectId} data-busy={busy === c.projectId || undefined}>
              <span translate="no">
                {c.name}
                {on?.trouble ? <small data-trouble="">{on.trouble}</small> : on?.public ? <small>Anyone can read it</small> : null}
              </span>
              <Switch label={`Listen in ${c.name}`} on={Boolean(on)} onChange={(v) => void set(c.projectId, v)} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
