import type { Transfer } from '@beluga/core/store.js';
import { formatBytes } from '@beluga/shared/format.js';
import { progressLine } from '@beluga/shared/transfer-policy.js';
import { Icon } from '../components/Icon.js';
import { IconButton, cx } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { useNow } from './Items.js';
import s from './transfer.module.css';

/** How long an ended transfer stays in the stack. */
const SHOW_ENDED_MS = 8000;
const LIVE = new Set<Transfer['status']>(['active', 'waiting']);

/** The rows worth showing now: those moving, and those that just ended. */
export function shownTransfers(all: readonly Transfer[], ended: ReadonlyMap<string, number>, now: number): Transfer[] {
  return all.filter((t) => LIVE.has(t.status) || (t.status !== 'asking' && now - (ended.get(t.id) ?? now) < SHOW_ENDED_MS));
}

/** One line under the bar: how far, how fast, how long; or how it ended. */
export function transferLine(t: Transfer): string {
  const them = t.from || 'them';
  if (t.status === 'waiting') return `Paused at ${formatBytes(t.received)}: waiting for ${them} to come back`;
  if (t.status === 'done') return t.direction === 'out' ? `Sent to ${them}` : `Saved${t.savedTo ? ` to ${t.savedTo}` : ''}`;
  if (t.status === 'cancelled') return t.error && t.error !== 'Cancelled' ? t.error : 'Cancelled';
  if (t.status === 'failed') return t.error ?? 'It didn’t go through';
  return progressLine(t.received, t.total, t.bytesPerSec ?? 0);
}

const endedAt = new Map<string, number>();

/**
 * Files coming and going (BLG-1294), bottom right: one row each with its bar, speed and time left,
 * and a Cancel. Small ones still being asked about are on their Transmit card instead.
 */
export function TransferStack() {
  const api = useApi();
  const all = useApp((st) => st.transfers);
  const now = useNow(all.some((t) => !LIVE.has(t.status)));
  for (const t of all) if (!LIVE.has(t.status) && t.status !== 'asking' && !endedAt.has(t.id)) endedAt.set(t.id, Date.now());
  const rows = shownTransfers(all, endedAt, now);
  if (!rows.length) return null;
  return (
    <div className={s.stack} aria-live="polite" aria-label="File transfers">
      {rows.map((t) => {
        const pct = t.total > 0 ? Math.min(100, Math.round((t.received / t.total) * 100)) : 0;
        const out = t.direction === 'out';
        return (
          <div key={t.id} className={cx(s.row, t.status === 'waiting' && s.waiting, t.status === 'done' && s.done, (t.status === 'failed' || t.status === 'cancelled') && s.failed)}>
            <div className={s.rowHead}>
              <Icon name={out ? 'send' : 'download'} size={13} />
              <span className={s.rowName} title={t.name}>
                {t.name}
              </span>
              <span className={s.line}>{out ? `to ${t.from}` : `from ${t.from}`}</span>
              {LIVE.has(t.status) ? <IconButton icon="x" label={`Cancel ${t.name}`} size="small" onClick={() => void api.host.cancelTransfer(t.id)} /> : null}
            </div>
            <div className={s.bar} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${t.name}: ${pct}%`}>
              <div className={s.fill} style={{ width: `${t.status === 'done' ? 100 : pct}%` }} />
            </div>
            <div className={s.line}>{transferLine(t)}</div>
          </div>
        );
      })}
    </div>
  );
}
