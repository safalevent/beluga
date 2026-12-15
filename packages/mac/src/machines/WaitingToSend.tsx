import { useEffect, useState } from 'react';
import { type OutboxView, waitingWords } from '@beluga/machines/outbox-words.js';
import { Icon } from '../components/Icon.js';
import { Button } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import { everyWhileShown } from '../lib/window-active.js';
import { machineOfClient } from './pane-clients.js';
import { currentMachines } from './use-machines.js';
import s from '../chat/pr-strip.module.css';

/** How often a conversation on a computer looks at what waits for it (this Mac's daemon keeps it). */
const LOOK_MS = 1_500;

/**
 * Above the box of a conversation on one of your computers (BLG-1333): each message you sent while
 * the computer was offline, as Waiting for <computer>, with Cancel. They send themselves, in order,
 * when it's back (machines/outbox.ts); then they show in the conversation as usual and go from here.
 * Nothing shows on this Mac's own conversations.
 */
export function WaitingToSend({ channel }: { channel: string }) {
  const { client } = useBeluga();
  const there = machineOfClient(client);
  const id = there?.id;
  const home = there?.home;
  const [items, setItems] = useState<readonly OutboxView[]>([]);
  useEffect(() => {
    if (!id || !home) return setItems([]);
    const look = (): void => void home.call('machines.outbox', id, channel).then((v) => setItems(v as readonly OutboxView[]), () => undefined);
    look();
    return everyWhileShown(look, LOOK_MS);
  }, [id, home, channel]);
  if (!id || !home || !items.length) return null;
  const name = currentMachines().find((m) => m.id === id)?.name ?? 'your computer';
  const cancel = (item: OutboxView): void => {
    setItems((now) => now.filter((i) => i.id !== item.id));
    void home.call('machines.outbox.cancel', item.id).catch(() => undefined);
  };
  return (
    <div className={s.strip} data-testid="waiting-to-send">
      {items.map((item) => (
        <div key={item.id} className={s.row}>
          <span className={s.main}>
            <Icon name="clock" size={13} />
            <span className={s.title} title={item.text}>
              {waitingWords(name)}: {item.text.length > 120 ? `${item.text.slice(0, 120)}…` : item.text}
            </span>
          </span>
          <Button size="small" variant="quiet" onClick={() => cancel(item)}>
            Cancel
          </Button>
        </div>
      ))}
    </div>
  );
}
