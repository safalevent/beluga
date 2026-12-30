import type { ReactNode } from 'react';
import { CONNECTED_APPS, type ConnectedApp, type OutsideAppView, WHALE_WORD } from '@beluga/core/outside/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { readsPrivate } from '@beluga/core/sentinel/clone.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { OUTSIDE_NAMES, type OutsideApp } from '@beluga/shared/outside.js';
import { Icon } from '../../components/Icon.js';
import { Switch } from '../../dialogs/settings-controls.js';
import { useBeluga } from '../../lib/beluga.js';
import { openOutside, outsideStatus } from '../../lib/outside.js';
import { useSentinelActions } from '../use-sentinel.js';
import { AppRow, Pill } from './AppRow.js';

/**
 * GitHub, Linear, Discord and Telegram (docs/outside.md) on a whale's page: a row for each that is
 * connected. The others are pills in one line (Elsewhere.tsx). Every one starts off.
 */
export const hasRow = (item: Sentinel, app: ConnectedApp, view: OutsideAppView): boolean => view.link !== 'off' || (item.outside?.apps.includes(app) ?? false);

/** Its reach with `app` on or off. The first one on: others may ask, unless it reads what is private. */
function reachWith(item: Sentinel, app: OutsideApp, on: boolean): { apps: OutsideApp[]; others: boolean } {
  const apps = (item.outside?.apps ?? []).filter((x) => x !== app);
  return { apps: on ? [...apps, app] : apps, others: item.outside?.others ?? !readsPrivate(item) };
}

/** How to talk to it there, with what you write marked. A bot's direct chat needs the name alone. */
function howTo(app: ConnectedApp, name: string, view: OutsideAppView): ReactNode {
  if (app === 'github' || app === 'linear') return <>Start a comment with <code>{`${WHALE_WORD} ${name}`}</code></>;
  return <>Write to <code>@{view.as ?? 'your bot'}</code> and start with <code>{name}</code></>;
}

export const APPS = CONNECTED_APPS;

export function OtherApp({ item, app, view }: { readonly item: Sentinel; readonly app: ConnectedApp; readonly view: OutsideAppView }) {
  const a = useSentinelActions();
  const { ui } = useBeluga();
  const { name } = botOf(item);
  const on = item.outside?.apps.includes(app) ?? false;
  const connected = view.link !== 'off';
  const status = outsideStatus(app, view);
  const noRepo = app === 'github' && connected && !view.repos?.length;
  const quiet = view.link === 'connecting' || view.link === 'standby' || view.link === 'idle';
  const broken = !connected || noRepo || (on && status.tone !== 'ok' && !quiet);
  const says = !connected ? `${OUTSIDE_NAMES[app]} isn’t connected any more.` : noRepo ? 'Pick a repository first.' : on && status.tone !== 'ok' && view.link !== 'idle' ? status.words : howTo(app, name, view);
  return (
    <AppRow
      mark={<Icon name={app} size={18} />}
      name={OUTSIDE_NAMES[app]}
      says={says}
      trouble={on && status.tone === 'error'}
      under={broken ? <div><Pill onClick={() => openOutside(ui, app)}>{!connected ? 'Connect Again' : noRepo ? 'Pick a Repository' : 'Look at It'}</Pill></div> : null}
    >
      <Switch label={`${name} on ${OUTSIDE_NAMES[app]}`} on={on} onChange={(v) => void a.act(() => a.api.outside(item.id, reachWith(item, app, v)))} />
    </AppRow>
  );
}
