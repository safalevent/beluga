import { useEffect, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { readsPrivate } from '@beluga/core/sentinel/clone.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { whalesIn } from '@beluga/core/slack/model.js';
import type { WhaleInSlack } from '@beluga/core/slack/whales/model.js';
import { SlackMark } from '../../components/SlackMark.js';
import { Icon } from '../../components/Icon.js';
import { Switch } from '../../dialogs/settings-controls.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openSettings } from '../../lib/native-routes.js';
import { openExternal } from '../../lib/system.js';
import { useSentinelActions } from '../use-sentinel.js';
import f from './inside.module.css';
import { OUTSIDE_NAMES } from '@beluga/shared/outside.js';
import { openOutside } from '../../lib/outside.js';
import { PickMenu } from '../../tasks/PickMenu.js';
import { CoverTalk } from '../places/CoverTalk.js';
import { AppRow, Pill } from './AppRow.js';
import { APPS, OtherApp, hasRow } from './ElsewhereOthers.js';
import s from './elsewhere.module.css';

/**
 * Where else it can be talked to (docs/sentinel-bots.md, Talked to from outside): a row per app. Every
 * whale starts with none. Under them, what counts for all of them: whether others there may ask it.
 */
export function Elsewhere({ item }: { readonly item: Sentinel }) {
  const a = useSentinelActions();
  const { ui } = useBeluga();
  const slack = useApp((st) => st.slack.link !== 'off');
  const view = useApp((st) => st.outside);
  // A friend's whale, and one that lives on a factory, is talked to in Beluga only.
  if (item.friend || item.from || item.askedBy || item.team) return null;
  const { outside } = item;
  const there = APPS.filter((app) => hasRow(item, app, view[app]));
  const not = APPS.filter((app) => !there.includes(app));
  const none = !slack && !there.length;
  return (
    <section className={f.block} aria-label="Where else I am">
      <h3 className={f.title}>Where else I am</h3>
      <div className={s.rows}>
        {slack ? <InSlack item={item} /> : null}
        {there.map((app) => <OtherApp key={app} item={item} app={app} view={view[app]} />)}
        {!slack || not.length ? (
          <div className={s.more} data-none={none || undefined}>
            <span>{none ? 'Only here so far. I can also be on' : 'I can also be on'}</span>
            {slack ? null : (
              <Pill onClick={() => openSettings(ui, 'slack')}>
                <SlackMark size={14} />
                Slack
              </Pill>
            )}
            {not.map((app) => (
              <Pill key={app} onClick={() => openOutside(ui, app)}>
                <Icon name={app} size={14} />
                {OUTSIDE_NAMES[app]}
              </Pill>
            ))}
          </div>
        ) : null}
      </div>
      {outside ? (
        <label className={s.sub}>
          <span>
            Let other people ask me
            <small>{outside.others ? 'They only hear what is in my last reports.' : readsPrivate(item) ? 'Off, because I read private things. I answer only you.' : 'I answer only you.'}</small>
          </span>
          <Switch on={outside.others} onChange={(others) => void a.act(() => a.api.outside(item.id, { apps: [...outside.apps], others }))} label="Let other people ask me" />
        </label>
      ) : null}
      {outside?.apps.length ? <CoverTalk className={s.sub!} its /> : null}
    </section>
  );
}

const SAYS: Readonly<Record<WhaleInSlack['state'], (w: WhaleInSlack) => string>> = {
  adding: (w) => w.problem ?? 'Slack is making my user…',
  approval: () => 'Waiting for your Slack admin. Once they say yes, I join by myself.',
  on: (w) => w.problem ?? `I’m @${w.name} there. Mention me in a channel, or write to me.`,
  leaving: (w) => w.problem ?? 'I’m leaving Slack…',
  unsure: (w) => w.problem ?? '',
  left: (w) => w.problem ?? '',
};
const URL_SAYS: Readonly<Partial<Record<WhaleInSlack['state'], string>>> = { approval: 'Ask the Admin', unsure: 'Open Slack Apps', left: 'Open the App' };

function InSlack({ item }: { readonly item: Sentinel }) {
  const api = useApi();
  const { client, ui } = useBeluga();
  const whales = useApp((st) => whalesIn(st.slack));
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const there = whales.each[item.id];
  const join = async (): Promise<void> => {
    setBusy(true);
    setRefused('');
    const r = await api.slack.addWhale(item.id).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (!r.ok) setRefused(r.error);
    setBusy(false);
  };
  const leave = (): void => {
    setRefused('');
    void api.slack.removeWhale(item.id).catch((e: unknown) => toast(client, e instanceof Error ? e.message : String(e), 'error'));
  };
  const mark = <SlackMark size={18} />;
  const reports = <Reports item={item} />;
  if (!whales.ready && !there) {
    return (
      <AppRow
        mark={mark}
        name="Slack"
        says={whales.by ? `I can post my reports there. ${whales.by} can let whales join with their own name.` : 'I can post my reports there, or join with my own name.'}
        under={
          <div className={s.ways}>
            {reports}
            {whales.by ? null : <Pill onClick={() => openSettings(ui, 'slack')}>Join With My Own Name</Pill>}
          </div>
        }
      />
    );
  }
  if (there?.state === 'unsure' || there?.state === 'left') {
    return (
      <AppRow
        mark={mark}
        name="Slack"
        trouble
        says={SAYS[there.state](there)}
        under={
          <div className={s.ways}>
            <Pill onClick={() => void openExternal(there.url!)}>
              {URL_SAYS[there.state]}
              <Icon name="external" size={11} />
            </Pill>
            <Pill onClick={leave}>
              {there.state === 'left' ? 'It’s Deleted' : 'Leave It'}
            </Pill>
            {there.state === 'unsure' ? (
              <Pill disabled={busy} onClick={() => void join()}>
                Try Again
              </Pill>
            ) : null}
          </div>
        }
      />
    );
  }
  const on = busy || (there !== undefined && there.state !== 'leaving');
  // What Slack refused is said again by the row's own state while that is still there.
  const trouble = Boolean((there?.problem ?? refused) && !busy);
  return (
    <AppRow
      mark={mark}
      name="Slack"
      trouble={trouble}
      says={busy ? 'Slack is making my user…' : there ? SAYS[there.state](there) : refused || `I join your workspace as @${botOf(item).name}, with my own face.`}
      under={
        <div className={s.ways}>
          {there?.state === 'approval' && there.url ? (
            <Pill onClick={() => void openExternal(there.url!)}>
              {URL_SAYS.approval}
              <Icon name="external" size={11} />
            </Pill>
          ) : there?.state === 'adding' && there.problem && !busy ? (
            <Pill onClick={() => void join()}>
              Try Now
            </Pill>
          ) : there?.state === 'on' && there.dm ? (
            <Pill onClick={() => void openExternal(there.dm!)}>
              Write to Me There
              <Icon name="external" size={11} />
            </Pill>
          ) : null}
          {there?.state === 'on' || item.outside?.apps.includes('slack') ? reports : null}
        </div>
      }
    >
      <Switch on={on} onChange={(v) => (busy ? undefined : v ? void join() : leave())} label={`${botOf(item).name} in Slack`} />
    </AppRow>
  );
}

/** Where its reports go: a channel it is in, or one @Beluga is in. */
function Reports({ item }: { readonly item: Sentinel }) {
  const api = useApi();
  const a = useSentinelActions();
  const to = useApp((st) => whalesIn(st.slack).reports[item.id]);
  const [channels, setChannels] = useState<ReadonlyArray<{ readonly id: string; readonly name: string; readonly private: boolean }>>([]);
  useEffect(() => {
    let here = true;
    api.slack.whaleChannels(item.id).then((c) => here && setChannels(c), () => undefined);
    return () => void (here = false);
  }, [api, item.id, item.outside]);
  const all = to && !channels.some((c) => c.id === to.id) ? [{ ...to, private: false }, ...channels] : channels;
  const pick = (id: string): void => {
    const channel = all.find((c) => c.id === id);
    void a.act(() => api.slack.setWhaleReports(item.id, channel ? { id: channel.id, name: channel.name } : null));
  };
  return (
    <PickMenu<string> label="Send my reports to" chosen={[to?.id ?? '']} choices={[{ value: '', label: all.length ? 'No Channel' : 'No channel yet: invite me or @Beluga to one' }, ...all.map((c) => ({ value: c.id, label: c.private ? c.name : `#${c.name}` }))]} onPick={pick}>
      <Pill>
        {to ? `Reports Go to #${to.name}` : 'Send My Reports…'}
        <Icon name="chevronDown" size={10} />
      </Pill>
    </PickMenu>
  );
}
