import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `chrome.*` method does (see chrome-access-api.ts). */

type ChromeMethod = Extract<Method, `chrome.${string}`>;
type ChromeHandlers = { readonly [M in ChromeMethod]: (s: Session, ...args: Args<M>) => unknown };

export const CHROME_ACCESS_HANDLERS = {
  'chrome.access': (s) => s.host.chromeAccess.view(),
  'chrome.revoke': (s, root) => s.host.chromeAccess.revoke(root),
  'chrome.clearLog': (s) => s.host.chromeAccess.clearLog(),
} satisfies ChromeHandlers;
