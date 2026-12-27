import type { ReactNode } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { ClientStore } from '@beluga/client/client-store.js';
import { initialState } from '@beluga/core/store.js';
import { BelugaProvider } from './lib/beluga.js';
import { apply } from './lib/prefs.js';
import './styles/tokens.css';
import './styles/base.css';

/**
 * What a Live preview of one of the window's parts draws inside (Settings › Advanced › Experimental › Live
 * previews finds this file by its name): Beluga's context with a client that has no daemon behind
 * it. Its state is a fresh one (no chats, no friends) and every call waits (as from a busy
 * daemon), so a part draws as it does on a new Mac while it loads. A scene can wrap a part in a store of its own for richer data.
 * Never imported by the app itself.
 */

const domain = initialState('preview');
const store = new ClientStore({ getState: () => domain, subscribe: () => () => undefined });

/** A call's answer: none yet, as from a daemon still busy, so a part draws as it does while it waits. */
const waiting = (): Promise<never> => new Promise<never>(() => undefined);

/** Any call (`api.chat.send(…)`): waits. */
const calls: unknown = new Proxy(
  {},
  { get: (_t, ns) => (ns === 'then' ? undefined : new Proxy(waiting, { get: (_f, m) => (m === 'then' ? undefined : waiting) })) },
);

/** The client: its store and calls; any other method it's asked for (`client.call(…)`) waits too. */
const client = new Proxy({ store, api: calls } as Record<string | symbol, unknown>, {
  get: (t, key) => (key in t ? t[key] : key === 'then' ? undefined : waiting),
}) as unknown as SocketClient;

// The theme's variables (palette, density, type size) as the window sets them; the preview's own
// Light or Dark canvas, when it has one already, stays.
const canvas = document.documentElement.getAttribute('data-beluga-canvas');
apply();
if (canvas) document.documentElement.dataset.theme = canvas;

export default function PreviewWrapper({ children }: { children: ReactNode }) {
  return (
    <BelugaProvider client={client}>
      <Tooltip.Provider delayDuration={300}>{children}</Tooltip.Provider>
    </BelugaProvider>
  );
}
