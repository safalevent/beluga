import { useEffect, useState } from 'react';
import { REMEMBER_DAYS, botOf, rememberWords } from '@beluga/core/sentinel/bot.js';
import { sizeWords } from '@beluga/core/sentinel/columns.js';
import type { Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { Select } from '../../components/Select.js';
import { useApp } from '../../lib/beluga.js';
import { useSentinelActions } from '../use-sentinel.js';
import c from '../sentinel.module.css';
import s from './bot.module.css';

type Bytes = Awaited<ReturnType<ReturnType<typeof useSentinelActions>['api']['dataList']>>['bytes'];

const KINDS = [
  { key: 'runs', label: 'Reports and outputs' },
  { key: 'documents', label: 'Documents' },
  { key: 'numbers', label: 'Numbers' },
  { key: 'chat', label: 'This chat' },
] as const satisfies ReadonlyArray<{ readonly key: keyof Bytes; readonly label: string }>;

/** How much it keeps, as one bar, and for how long: past its days a run and its files go by themselves; kept numbers stay on their charts. */
export function MemoryCard({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const a = useSentinelActions();
  const [bytes, setBytes] = useState<Bytes>();
  const last = useApp((st) => st.sentinel.runs.filter((r) => r.sentinelId === item.id).reduce((n, r) => Math.max(n, r.endedAt ?? 0), 0));
  useEffect(() => {
    let alive = true;
    a.api.dataList(item.id).then(
      (got) => alive && setBytes(got.bytes),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [a, item.id, last, item.remember]);
  const total = bytes ? KINDS.reduce((n, k) => n + bytes[k.key], 0) : 0;
  const days = item.remember ?? 0;
  const choices: number[] = (REMEMBER_DAYS as readonly number[]).includes(days) ? [...REMEMBER_DAYS] : [...REMEMBER_DAYS.filter(Boolean), days].sort((x, y) => x - y).concat(0);
  return (
    <section className={c.card} aria-label="Memory" data-testid="bot-memory">
      <header className={c.cardHead}>
        <h3 className={c.cardTitle}>Memory</h3>
      </header>
      {/* A factory's is kept there. */}
      {bytes && !item.from ? (
        <>
          <p className={s.size}>
            <strong>{sizeWords(total)}</strong> on disk
          </p>
          {total ? (
            <>
              <div className={s.sizeBar} aria-hidden="true">
                {KINDS.map((k) => (bytes[k.key] ? <i key={k.key} data-kind={k.key} style={{ flexGrow: bytes[k.key] }} /> : null))}
              </div>
              <ul className={s.sizeKey}>
                {KINDS.filter((k) => bytes[k.key]).map((k) => (
                  <li key={k.key}>
                    <i data-kind={k.key} aria-hidden="true" />
                    {k.label}
                    <span>{sizeWords(bytes[k.key])}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
      <div className={s.remember}>
        <span>Remembers its runs for</span>
        <Select label="How long it remembers its runs" size="small" value={String(days)} options={choices.map((d) => ({ value: String(d), label: rememberWords(d), ...(d ? {} : { description: 'Up to its last 200 runs' }) }))} onChange={(v) => save({ remember: Number(v) })} />
      </div>
      <p className={s.rememberHint}>Older runs and their files go by themselves. {botOf(item).name}’s last five runs always stay, and so do the numbers on your charts.</p>
    </section>
  );
}
