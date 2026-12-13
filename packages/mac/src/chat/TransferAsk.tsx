import { useState } from 'react';
import type { Approval } from '@beluga/core/store.js';
import { formatBytes } from '@beluga/shared/format.js';
import { confirmPhrase, formatEta, offersAlways, transmitLabel, typedConfirmOk } from '@beluga/shared/transfer-policy.js';
import { Icon } from '../components/Icon.js';
import { Button } from '../components/ui.js';
import { useApi } from '../lib/beluga.js';
import s from './transfer.module.css';

/**
 * A big file wants to come to you (BLG-1294): what it is, where it lands, the disk after, and one
 * button that names the action and the size ("Transmit 71 MB file"). Over 2 GB you type the size
 * to confirm: nothing is focused for you, and Enter never confirms. Always is only offered below 2 GB.
 */
export function TransferAsk({ approval }: { approval: Approval }) {
  const api = useApi();
  const info = approval.transfer;
  const [typed, setTyped] = useState('');
  if (!info) return null;
  const big = info.tier !== 'ask';
  const ready = !big || typedConfirmOk(typed, info.size);
  const label = transmitLabel(info.size, info.files);
  const answer = (a: 'yes' | 'always' | 'no'): void => void api.host.answerApproval(a, approval.id, a !== 'no' && big ? typed : undefined);
  return (
    <div className={s.ask}>
      <dl className={s.facts}>
        <dt>{info.files > 1 ? 'Files' : 'File'}</dt>
        <dd className={s.name}>{info.files > 1 ? `${info.name} and ${info.files - 1} more` : info.name}</dd>
        <dt>Size</dt>
        <dd>{formatBytes(info.size)}</dd>
        <dt>From</dt>
        <dd>{info.peerName}</dd>
        <dt>To</dt>
        <dd className={s.path}>{info.dest}</dd>
        <dt>Disk</dt>
        <dd>
          {formatBytes(info.free)} free now, {formatBytes(info.freeAfter)} after
        </dd>
        <dt>Time</dt>
        <dd>{formatEta(info.etaSec)} at a usual speed</dd>
      </dl>
      {big ? (
        <div className={s.warn} role="note">
          <Icon name="alert" size={13} />
          <span>
            This is a big file: it uses {formatBytes(info.size)} of your disk.
            {info.tier === 'huge' ? ' Over 5 GB, it can take a long time and fill much of your disk.' : ''} You or {info.peerName} can cancel it at any time.
          </span>
        </div>
      ) : null}
      {big ? (
        <label className={s.typed}>
          <span>
            Type <strong>{confirmPhrase(info.size)}</strong> to transmit it
          </span>
          <input
            type="text"
            value={typed}
            spellCheck={false}
            autoComplete="off"
            aria-label={`Type ${confirmPhrase(info.size)} to confirm`}
            onChange={(e) => setTyped(e.target.value)}
            // Enter never confirms a big file: only the button does.
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
          />
        </label>
      ) : null}
      <div className={s.actions}>
        <Button
          size="small"
          variant="primary"
          disabled={!ready}
          onClick={() => answer('yes')}
          // Enter on a focused confirm never sends a big one either.
          onKeyDown={(e) => {
            if (big && e.key === 'Enter') e.preventDefault();
          }}
        >
          {label}
        </Button>
        {offersAlways(info.tier) ? (
          <Button size="small" onClick={() => answer('always')}>
            Always from {info.peerName}
          </Button>
        ) : null}
        <Button size="small" variant="quiet" onClick={() => answer('no')}>
          Decline
        </Button>
      </div>
    </div>
  );
}
