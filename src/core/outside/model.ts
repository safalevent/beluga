import type { Sentinel } from '../sentinel/model.js';
import type { OutsideApp } from '../../shared/outside.js';

/**
 * Whales talked to on GitHub, Linear, Discord and Telegram (docs/outside.md), as screens see it.
 * Never a token: those stay in ~/.beluga/outside.json. Browser-safe.
 */

/** The apps this folder connects. Slack has its own bot (core/slack). */
export const CONNECTED_APPS = ['github', 'linear', 'discord', 'telegram'] as const satisfies readonly OutsideApp[];
export type ConnectedApp = (typeof CONNECTED_APPS)[number];

export type OutsideLink =
  /** Not connected here. */
  | 'off'
  /** Connected, and nothing to listen for: no whale is let there (or, on GitHub, no repository is picked). */
  | 'idle'
  | 'connecting'
  | 'listening'
  /** Another computer of yours listens with the same account. */
  | 'standby'
  | 'error';

export interface OutsideRepo {
  /** "acme/web": the same on every computer of yours, whatever its project is called there. */
  readonly name: string;
  /** You agreed that whales answer there although anyone can read it. */
  readonly public?: true;
  /** Why it can't be read or answered in, in words. */
  readonly trouble?: string;
}

export interface OutsideAppView {
  readonly link: OutsideLink;
  /** The account or bot it is connected as, as that app names it. */
  readonly as?: string;
  /** Who you are there: only this account counts as you. */
  readonly me?: string;
  readonly error?: string;
  /** GitHub: where it listens. */
  readonly repos?: readonly OutsideRepo[];
  /** Discord: the page that puts the bot on a server. */
  readonly invite?: string;
}

export type OutsideView = Readonly<Record<ConnectedApp, OutsideAppView>>;

export interface OutsideSlice {
  readonly outside: OutsideView;
}

const off: OutsideAppView = { link: 'off' };
export const initialOutside: OutsideSlice = { outside: { github: off, linear: off, discord: off, telegram: off } };

export type OutsideAction = { readonly type: 'outside'; readonly outside: OutsideView };

/** A repository's answer to being switched on: a public one asks first, in words, once. */
export type RepoAnswer = { readonly ok: true } | { readonly ok: false; readonly public: true; readonly name: string } | { readonly ok: false; readonly error: string };

/** A project of yours on GitHub that whales could listen in. */
export interface RepoChoice {
  readonly projectId: string;
  readonly project: string;
  readonly name: string;
}

/** The code that links your account, shown once: you send it to the bot from that account. */
export interface OwnerCode {
  readonly code: string;
  /** When it stops working (ms). */
  readonly until: number;
  /** Telegram: opens the bot with the code filled in. */
  readonly link?: string;
}

/** Whether one can be talked to outside Beluga at all: yours, and living with you. */
export const canGoOutside = (s: Pick<Sentinel, 'friend' | 'askedBy' | 'team' | 'from'>): boolean => !s.friend && !s.askedBy && !s.team && !s.from;

/** What starts a message to a whale where there is no bot to mention. An @ would call whoever has that name. */
export const WHALE_WORD = '/whale';
