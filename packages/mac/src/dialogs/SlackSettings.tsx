import { type FormEvent, useEffect, useState } from 'react';
import type { SlackMention, SlackView } from '@beluga/core/slack/model.js';
import { ago } from '@beluga/shared/render/format.js';
import { Button, Dot, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { openExternal } from '../lib/system.js';
import { Group, Row, Select } from './settings-controls.js';
import s from './settings.module.css';
import k from './slack.module.css';

/**
 * Settings › Slack (docs/slack.md): one Slack app per team, made from Beluga's manifest. Whoever
 * makes it pastes its two tokens here; everyone else connects from Slack, with the Connect link the
 * bot sends them (beluga://slack/connect…, lib/native.ts). Tokens go in once and never come back.
 */

const errorText = (err: unknown): string => (err instanceof Error ? err.message.replace(/^Bad arguments for [\w.]+: /, '') : String(err));

type Tone = 'ok' | 'warn' | 'error' | 'muted';

const MENTION: Readonly<Record<SlackMention['state'], { readonly tone: Tone; readonly words: string }>> = {
  started: { tone: 'ok', words: 'Started' },
  followed: { tone: 'ok', words: 'Followed up' },
  waiting: { tone: 'warn', words: 'Waiting' },
  refused: { tone: 'error', words: 'Refused' },
};

export function SlackSettings() {
  const slack = useApp((st) => st.slack);
  return (
    <>
      {slack.offer ? <ConnectOffer offer={slack.offer} /> : null}
      {slack.link === 'off' ? <SlackSetup /> : <SlackConnected slack={slack} />}
    </>
  );
}

/** A Connect link brought a team's app: nothing is kept until you say so here. */
function ConnectOffer({ offer }: { readonly offer: NonNullable<SlackView['offer']> }) {
  const api = useApi();
  const { client } = useBeluga();
  const [busy, setBusy] = useState(false);
  const answer = async (yes: boolean): Promise<void> => {
    setBusy(true);
    try {
      const r = await api.slack.answerLink(yes);
      if (!r.ok) toast(client, r.error, 'error');
      else if (yes) toast(client, `Connected to ${offer.team}`, 'success');
    } catch (err) {
      toast(client, errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Group title="Connect to Slack?">
      <Row label={`${offer.team} as ${offer.me}`} detail={`${offer.from} sent this link. When ${offer.me} mentions @Beluga in ${offer.team}, the work starts on your computers.`}>
        <Button size="small" variant="quiet" disabled={busy} onClick={() => void answer(false)}>
          Not Now
        </Button>
        <Button size="small" variant="primary" disabled={busy} onClick={() => void answer(true)}>
          Connect
        </Button>
      </Row>
    </Group>
  );
}

// ---- not connected: make the team's app, or join from a Connect link ----

function SlackSetup() {
  const api = useApi();
  const { client } = useBeluga();
  const [bot, setBot] = useState('');
  const [app, setApp] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState<'' | 'tokens' | 'link'>('');
  const [error, setError] = useState('');
  const [linkError, setLinkError] = useState('');

  const createApp = (): void => {
    void api.slack.manifest().then(
      ({ url }) => openExternal(url),
      (err: unknown) => toast(client, errorText(err), 'error'),
    );
  };
  const copyManifest = (): void => {
    void api.slack
      .manifest()
      .then(({ manifest }) => copyText(manifest))
      .then(
        () => toast(client, 'Manifest copied', 'success'),
        (err: unknown) => toast(client, errorText(err), 'error'),
      );
  };

  const connect = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    setBusy('tokens');
    setError('');
    try {
      const r = await api.slack.setup(bot.trim(), app.trim());
      if (r.ok) toast(client, `Connected to ${r.team}`, 'success');
      else setError(r.error);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };

  const openLink = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    setBusy('link');
    setLinkError('');
    try {
      const r = await api.slack.connectLink(link.trim());
      if (!r.ok) setLinkError(r.error);
      else if (!r.confirm) toast(client, `Connected to ${r.team}`, 'success');
    } catch (err) {
      setLinkError(errorText(err));
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <p className={k.lead}>
        Mention @Beluga in Slack and a worktree starts on your computer. One person on the team makes the Slack app once. Everyone else just mentions @Beluga: no tokens needed.
      </p>
      <Group title="Set up Slack">
        <Row label="Create the Slack app" detail="Slack opens with Beluga’s app filled in. Pick your workspace, then install it.">
          <Button size="small" variant="quiet" icon="copy" onClick={copyManifest}>
            Copy Manifest
          </Button>
          <Button size="small" icon="external" onClick={createApp}>
            Create the Slack App
          </Button>
        </Row>
        <Row label="Paste its two tokens" detail="From the app’s pages in Slack: OAuth & Permissions, and Basic Information › App-Level Tokens." />
        <form className={s.endpointForm} onSubmit={(ev) => void connect(ev)}>
          <TokenField label="Bot token" hint="Bot User OAuth Token, starts with xoxb-" value={bot} onChange={setBot} />
          <TokenField label="App token" hint="App-Level Token with connections:write, starts with xapp-" value={app} onChange={setApp} />
          {error ? <div className={k.error}>{error}</div> : null}
          <div className={s.endpointBar}>
            <Button size="small" variant="primary" type="submit" disabled={busy !== '' || !bot.trim() || !app.trim()}>
              {busy === 'tokens' ? 'Connecting…' : 'Connect'}
            </Button>
          </div>
        </form>
      </Group>
      <Group title="Join from Slack">
        <Row label="Have a Connect link from Slack?" detail="Your team has the app already? Mention @Beluga in Slack: it sends you a Connect link only you see. Clicking it opens Beluga, or paste it here." />
        <form className={s.endpointForm} onSubmit={(ev) => void openLink(ev)}>
          <div className={cx(s.endpointField, k.field)}>
            <span>Link</span>
            <input className={s.text} aria-label="Connect link" autoComplete="off" spellCheck={false} placeholder="beluga://slack/connect?…" value={link} onChange={(ev) => setLink(ev.target.value)} />
            <Button size="small" type="submit" disabled={busy !== '' || !link.trim()}>
              {busy === 'link' ? 'Connecting…' : 'Connect'}
            </Button>
          </div>
          {linkError ? <div className={k.error}>{linkError}</div> : null}
        </form>
      </Group>
    </>
  );
}

function TokenField({ label, hint, value, onChange }: { readonly label: string; readonly hint: string; readonly value: string; readonly onChange: (v: string) => void }) {
  return (
    <div className={cx(s.endpointField, k.field)}>
      <span>{label}</span>
      <input className={s.text} aria-label={hint} type="password" autoComplete="off" spellCheck={false} placeholder={hint} value={value} onChange={(ev) => onChange(ev.target.value)} />
    </div>
  );
}

// ---- connected: how it is, where mentions go, what came in ----

function statusOf(v: SlackView): { readonly tone: Tone; readonly words: string } {
  const others = v.listeners !== undefined ? ` ${v.listeners === 1 ? 'One Beluga listens' : `${v.listeners} Belugas listen`} for the team.` : '';
  if (v.link === 'listening') return { tone: 'ok', words: `Listening.${others}` };
  if (v.link === 'standby') return { tone: 'muted', words: `Standing by: takes over when a listening Beluga goes.${others}` };
  if (v.link === 'connecting') return { tone: 'warn', words: 'Connecting…' };
  return { tone: 'error', words: v.error ?? 'Can’t reach Slack' };
}

function SlackConnected({ slack }: { readonly slack: SlackView }) {
  const api = useApi();
  const { client } = useBeluga();
  const [busy, setBusy] = useState(false);
  const status = statusOf(slack);

  const disconnect = (): void => {
    setBusy(true);
    void api.slack.disconnect().then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        toast(client, errorText(err), 'error');
      },
    );
  };

  return (
    <>
      <Group title="Connected">
        <Row
          label="Slack workspace"
          detail={
            <span className={k.state}>
              <Dot tone={status.tone} />
              <span>
                {slack.team ? <b className={k.team}>{slack.team.name}. </b> : null}
                {status.words}
              </span>
            </span>
          }
        >
          <Button size="small" variant="quiet" tone="error" disabled={busy} onClick={disconnect}>
            Disconnect
          </Button>
        </Row>
        <Row label="You in Slack" detail={slack.me ? undefined : 'Send @Beluga a direct message in Slack to link yourself.'}>
          {slack.me ? <span className={k.me}>{slack.me.name}</span> : null}
        </Row>
      </Group>
      <WhereMentionsGo slack={slack} />
      <RecentMentions recent={slack.recent} />
    </>
  );
}

interface Channel {
  readonly id: string;
  readonly name: string;
  readonly private: boolean;
}

const sameNames = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((n, i) => n === b[i]);

function WhereMentionsGo({ slack }: { readonly slack: SlackView }) {
  const api = useApi();
  const { client } = useBeluga();
  const projects = useApp((st) => [...new Set(st.projects.map((p) => p.name))].sort((a, b) => a.localeCompare(b)), sameNames);
  const [channels, setChannels] = useState<readonly Channel[] | undefined>(undefined);
  const [problem, setProblem] = useState('');
  const live = slack.link === 'listening' || slack.link === 'standby';

  useEffect(() => {
    if (!live) return;
    let alive = true;
    api.slack.channels().then(
      (list) => alive && (setChannels(list), setProblem('')),
      (err: unknown) => alive && setProblem(errorText(err)),
    );
    return () => {
      alive = false;
    };
  }, [api, live]);

  const save = (map: Readonly<Record<string, string>>, fallback: string | null): void => {
    void api.slack.setProjects({ ...map }, fallback).catch((err: unknown) => toast(client, errorText(err), 'error'));
  };
  const setChannel = (id: string, project: string): void => {
    const { [id]: _was, ...rest } = slack.channels;
    save(project ? { ...rest, [id]: project } : rest, slack.defaultProject ?? null);
  };

  const options = projects.map((name) => ({ value: name, label: name }));
  return (
    <Group title="Where mentions go">
      <Row label="Default project" detail="For a mention in a channel with no project of its own. A mention can also name its project.">
        <Select size="small" label="Default project" value={slack.defaultProject ?? ''} placeholder="Pick a project" options={[{ value: '', label: 'None' }, ...options]} onChange={(v) => save(slack.channels, v || null)} />
      </Row>
      {problem ? <div className={s.note}>{problem}</div> : null}
      {!problem && channels === undefined ? <div className={s.note}>{live ? 'Looking for channels…' : 'Channels show once Beluga is connected.'}</div> : null}
      {channels?.length === 0 ? <div className={s.note}>Beluga isn’t in any channel yet. Invite @Beluga to one in Slack.</div> : null}
      {channels?.map((c) => (
        <Row key={c.id} label={`${c.private ? '' : '#'}${c.name}`} name detail={c.private ? 'Private channel' : undefined}>
          <Select size="small" label={`Project for ${c.name}`} value={slack.channels[c.id] ?? ''} options={[{ value: '', label: 'Default' }, ...options]} onChange={(v) => setChannel(c.id, v)} />
        </Row>
      ))}
    </Group>
  );
}

function RecentMentions({ recent }: { readonly recent: readonly SlackMention[] }) {
  const { ui } = useBeluga();
  const actions = useActions();
  const open = (chat: string): void => {
    ui.patch({ settings: undefined });
    actions.run({ type: 'open_ws', id: chat.replace(/^ws:/, '') });
  };
  return (
    <Group title="Recent mentions">
      {recent.length === 0 ? <div className={s.note}>None yet. Mention @Beluga in a channel it’s in.</div> : null}
      {recent.map((m) => (
        <div key={m.id} className={cx(s.row, k.mention)}>
          <div className={s.rowText}>
            <div className={k.mentionHead}>
              <span className={k.where}>{m.where}</span>
              <span className={k.badge} title={m.why}>
                <Dot tone={MENTION[m.state].tone} />
                {MENTION[m.state].words}
              </span>
              <span className={k.at}>{ago(m.at)}</span>
            </div>
            <div className={k.text}>{m.text}</div>
            {m.why ? <div className={s.rowDetail}>{m.why}</div> : null}
          </div>
          {m.chat ? (
            <div className={s.control}>
              <Button size="small" variant="quiet" onClick={() => open(m.chat!)}>
                Open
              </Button>
            </div>
          ) : null}
        </div>
      ))}
    </Group>
  );
}
