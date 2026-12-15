import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import type { CopyView } from '@beluga/machines/copy-words.js';
import { Icon } from '../components/Icon.js';
import { Button, cx } from '../components/ui.js';
import { useMaybeBeluga } from '../lib/beluga.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import s from '../components/update.module.css';
import { copySheetWords } from './copy-sheet-model.js';

/**
 * A copied Beluga asks once (BLG-1339): over the window until you choose. Make It One of My Devices
 * (the main action) signs this computer in as one more device of yours; Start Fresh keeps the copied
 * account aside and starts a new one. Settings › Your Computers keeps This Mac Is Me for the rare case.
 */
export function CopySheet() {
  const beluga = useMaybeBeluga();
  const client = beluga?.client;
  const [copy, setCopy] = useState<CopyView | undefined>();
  const [busy, setBusy] = useState<'mine' | 'fresh' | undefined>();
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    if (!client) return;
    void client.call('machines.copy').then((v) => setCopy(v as CopyView), () => undefined);
  }, [client]);
  if (!client || !copy?.copied) return null;
  const here = upFirst(thisComputer());
  const words = copySheetWords(copy, here);
  const choose = (which: 'mine' | 'fresh'): void => {
    setBusy(which);
    setError(undefined);
    void client.call(which === 'mine' ? 'machines.copy.makeMine' : 'machines.copy.startFresh').then(
      () => setCopy({ copied: false }),
      (err: unknown) => {
        setBusy(undefined);
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  };
  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content className={s.sheet} aria-describedby={undefined} data-testid="copy-sheet" onEscapeKeyDown={(e) => e.preventDefault()} onPointerDownOutside={(e) => e.preventDefault()} onOpenAutoFocus={(e) => e.preventDefault()}>
          <div className={s.head}>
            <span className={s.mark}>
              <Icon name="copy" size={15} />
            </span>
            <div className={s.titles}>
              <Dialog.Title className={s.title}>{words.title}</Dialog.Title>
            </div>
          </div>
          <p className={s.line}>{words.what}</p>
          <p className={s.line}>
            <strong>Make It One of My Devices.</strong> {words.mine}
          </p>
          <p className={s.line}>
            <strong>Start Fresh.</strong> {words.fresh}
          </p>
          {error ? <p className={cx(s.line, s.error)}>{error}</p> : null}
          <div className={s.foot}>
            <Button variant="quiet" disabled={busy !== undefined} onClick={() => choose('fresh')}>
              {busy === 'fresh' ? 'Starting Fresh…' : 'Start Fresh'}
            </Button>
            <Button variant="primary" disabled={busy !== undefined} onClick={() => choose('mine')}>
              {busy === 'mine' ? 'Joining Your Devices…' : 'Make It One of My Devices'}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
