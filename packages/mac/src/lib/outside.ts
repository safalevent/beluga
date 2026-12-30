import { type ConnectedApp, type OutsideAppView } from '@beluga/core/outside/model.js';
import type { UiStore } from './beluga.js';
import { openSettings } from './native-routes.js';

/** How an app where whales answer is now, in words and with its dot (Settings › Connections › Whales, and About on a whale). */
export interface OutsideStatus {
  readonly tone: 'ok' | 'warn' | 'error' | 'muted';
  readonly words: string;
}

const NOTHING_YET: Readonly<Record<ConnectedApp, string>> = {
  github: 'Pick a repository, and let a whale answer here in its About',
  linear: 'Connected. Let a whale answer here in its About',
  discord: 'Connected. Let a whale answer here in its About',
  telegram: 'Connected. Let a whale answer here in its About',
};

export function outsideStatus(app: ConnectedApp, v: OutsideAppView): OutsideStatus {
  switch (v.link) {
    case 'off':
      return { tone: 'muted', words: 'Not connected' };
    case 'idle':
      return { tone: 'muted', words: NOTHING_YET[app] };
    case 'connecting':
      return { tone: 'warn', words: 'Connecting…' };
    case 'standby':
      return { tone: 'muted', words: 'Another computer of yours listens' };
    case 'error':
      return { tone: 'error', words: v.error ?? 'It can’t be reached now' };
    case 'listening': {
      if (app === 'github' && v.repos?.some((r) => r.trouble)) return { tone: 'warn', words: 'One of the repositories needs a look' };
      return needsMe(app, v) ? { tone: 'warn', words: 'Link your account, so that it knows you' } : { tone: 'ok', words: 'Listening' };
    }
  }
}

/** A bot that doesn't know which account is yours answers nobody. */
export const needsMe = (app: ConnectedApp, v: OutsideAppView): boolean => (app === 'discord' || app === 'telegram') && v.link !== 'off' && !v.me;

let openAt: ConnectedApp | undefined;
/** Settings › Connections › Whales with this app's part open. */
export function openOutside(ui: UiStore, app: ConnectedApp): void {
  openAt = app;
  openSettings(ui, 'outside');
}
/** The app that page was opened for, once. */
export function takeOpenAt(): ConnectedApp | undefined {
  const app = openAt;
  openAt = undefined;
  return app;
}
