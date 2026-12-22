import { useEffect, useState } from 'react';
import { SLOT_WAIT_TITLE, type SlotWait, slotWaitDetail } from '@beluga/shared/run-slots.js';
import { Icon } from '../components/Icon.js';
import { Button, Tip } from '../components/ui.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { FactoryQueuePlace } from '../factory/item/QueuePlace.js';
import s from './slot-wait.module.css';

/** Start now says Starting… this long at most: by then the run has begun and this card is gone, or it may be asked again. */
const STARTING_MS = 15_000;

/**
 * A message that waits only because your Claude already works in as many conversations as it may
 * at once (Settings › Claude › Working at once): says so, shows them as busy pills, and offers to
 * start it anyway or change the limit. On a factory (`wait.why`) its queue decides: no pills, and not
 * this computer's limit. `requestId`: yours to start now (else just the words).
 */
export function SlotWaitNotice({ wait, requestId }: { wait: SlotWait; requestId?: string }) {
  const { client, ui } = useBeluga();
  const busy = Math.max(wait.running, wait.limit);
  // The run can take a moment to begin (a factory looks at its model server first): the button says so meanwhile.
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    if (!starting) return;
    const t = setTimeout(() => setStarting(false), STARTING_MS);
    return () => clearTimeout(t);
  }, [starting]);
  const startNow = (): void => {
    setStarting(true);
    client.api.host.promote(requestId ?? '').then(
      (ok) => {
        if (!ok) setStarting(false);
      },
      (err: unknown) => {
        setStarting(false);
        toast(client, err instanceof Error ? err.message : String(err), 'error');
      },
    );
  };
  return (
    <div className={s.wait} role="status">
      <span className={s.icon}>
        <Icon name="gauge" size={14} />
      </span>
      <div className={s.body}>
        <div className={s.title}>{SLOT_WAIT_TITLE}</div>
        <div className={s.detail}>
          {slotWaitDetail(wait)} <FactoryQueuePlace />
        </div>
        {wait.why ? null : (
          <Tip label={`${busy} of ${wait.limit} at once`}>
            <span className={s.pills} aria-label={`${busy} of ${wait.limit} conversations working`}>
              {Array.from({ length: Math.min(busy, 30) }, (_, i) => (
                <span key={i} className={s.pill} />
              ))}
            </span>
          </Tip>
        )}
        {requestId ? (
          <div className={s.actions}>
            <Button size="small" icon="play" disabled={starting} onClick={startNow} title="Starts it now, past the limit">
              {starting ? 'Starting…' : 'Start now'}
            </Button>
            {wait.why ? null : (
              <Button size="small" variant="quiet" icon="gear" onClick={() => ui.patch({ settings: 'claude' })} title="Settings › Agent › Working at once">
                Change the limit
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
