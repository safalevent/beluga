import * as Popover from '@radix-ui/react-popover';
import { type ReactNode, useState } from 'react';
import { Button } from '../components/ui.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { errorText, quietly, useNetwork } from './use-net.js';
import { REACH_LINE } from './net-model.js';
import { PersonAvatar } from './Avatars.js';
import s from './network.module.css';

/**
 * The friends network is turned on and didn't start (BLG-1772): it stands where your status is, so
 * it never looks like you're online, or like you turned it off. Why, and Try Again (it also tries by itself).
 */
export function NetworkDownBar({ extra }: { readonly extra?: ReactNode }) {
  const { client } = useBeluga();
  const why = useNetwork().down;
  const name = useApp((st) => st.self?.name ?? '');
  const id = useApp((st) => st.self?.peerId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const again = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await quietly(client, client.api.network.setEnabled(true));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const line = REACH_LINE.unreachable;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className={s.me} aria-label={line}>
          <PersonAvatar name={name} id={id} state="offline" size={32} />
          <span className={s.meText}>
            <span className={s.meName}>{name}</span>
            <span className={s.meStatus}>{line}</span>
          </span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={s.statusCard} side="top" align="start" sideOffset={6} collisionPadding={10} aria-label="Friends network">
          <div className={s.downCard}>
            <div className={s.meName}>The friends network isn’t running</div>
            <div className={s.welcomeText}>{error ?? why}. Beluga keeps trying by itself. Your chats and agents work as always.</div>
            <div className={s.welcomeButtons}>
              <Button variant="primary" size="small" disabled={busy} onClick={() => void again()}>
                {busy ? 'Trying…' : 'Try Again'}
              </Button>
            </div>
          </div>
          {extra ? <div className={s.roomPart}>{extra}</div> : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
