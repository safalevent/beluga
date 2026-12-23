import { useEffect, useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { awayWords } from '@beluga/shared/factory-away.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { toast, useBeluga } from '../../lib/beluga.js';
import { thisComputer } from '../../lib/os-words.js';
import { openExternal } from '../../lib/system.js';
import c from '../../machines/machines.module.css';
import { useFactoryHere } from './use-factory-item.js';

/**
 * A factory that can't be reached, above the message box of its chats and on its page: why, and the
 * one button that helps (Turn On Tailscale, Log In, Try Again). It goes by itself once it's linked.
 */

const TAILSCALE_DOWNLOAD = 'https://tailscale.com/download';
/** How long Connecting… stands after a click, before the reason (if there still is one) shows again. */
const CONNECTING_MS = 20_000;

/** Above the message box of a chat on a factory. */
export function FactoryAwayHere() {
  const factory = useFactoryHere();
  return factory ? <FactoryAwayStrip factory={factory} /> : null;
}

export function FactoryAwayStrip({ factory }: { readonly factory: FactoryView }) {
  const { home } = useBeluga();
  const [connecting, setConnecting] = useState(false);
  const { away, online, name } = factory;
  useEffect(() => {
    if (!connecting) return;
    if (online) return setConnecting(false);
    const t = setTimeout(() => setConnecting(false), CONNECTING_MS);
    return () => clearTimeout(t);
  }, [connecting, online]);

  if (online || (!away && !connecting)) return null;
  if (connecting || !away) {
    return (
      <div className={c.runsThere} role="status" data-factory-away="connecting">
        <Icon name="refresh" size={14} />
        <span className={c.runsThereWords}>
          <span className={c.runsThereTitle}>Connecting to {name}…</span>
        </span>
      </div>
    );
  }
  const words = awayWords(away, name, thisComputer());
  const fix = async (): Promise<void> => {
    if (away === 'tailscale_missing') return openExternal(TAILSCALE_DOWNLOAD);
    setConnecting(true);
    try {
      const { login } = ((await home.call('factory.connect', factory.id)) ?? {}) as { readonly login?: string };
      if (login) await openExternal(login);
    } catch (err) {
      setConnecting(false);
      toast(home, err instanceof Error ? err.message : String(err), 'warn');
    }
  };
  return (
    <div className={c.runsThere} role="status" data-factory-away={away}>
      <span className={away === 'unknown' ? undefined : c.awayIcon}>
        <Icon name="plug" size={14} />
      </span>
      <span className={c.awayWords}>
        <span className={c.runsThereTitle}>{words.title}</span>
        <span className={c.runsThereSub}>{words.sub}</span>
      </span>
      <Button size="small" onClick={() => void fix()}>
        {words.action}
      </Button>
    </div>
  );
}
