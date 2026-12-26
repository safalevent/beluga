import { type KeyboardEvent, type ReactNode, useRef } from 'react';
import { rememberWords } from '@beluga/core/sentinel/bot.js';
import { type Sentinel, runsOf } from '@beluga/core/sentinel/model.js';
import { useApp } from '../lib/beluga.js';
import { dotStrip } from './sentinel-model.js';
import s from './hood.module.css';

export type HoodPart = 'steps' | 'runs' | 'memory' | 'limits';

/** Dots drawn of a longer row: the picture says "a few", the number says how many. */
const DOTS = 5;
const RUNS = 9;

/**
 * What a sentinel is made of, each part as a picture of what is in it: its steps on their line, how
 * the last runs went, how far back it remembers, how long it may take. The open one has its colour.
 * Tabs: one stop for Tab, the arrows go between them.
 */
export function HoodParts({ item, part, onPart }: { item: Sentinel; part: HoodPart; onPart: (part: HoodPart) => void }) {
  const runs = useApp((st) => runsOf(st.sentinel, item.id));
  const row = useRef<HTMLDivElement>(null);
  const dots = dotStrip(runs).slice(-RUNS);
  const days = item.remember ?? 0;
  // A year fills it; everything does too.
  const back = days ? Math.min(1, Math.sqrt(days / 365)) : 1;
  const parts: ReadonlyArray<{ readonly part: HoodPart; readonly label: string; readonly said: string; readonly picture: ReactNode }> = [
    {
      part: 'steps',
      label: 'Steps',
      said: item.steps.length === 1 ? '1 step' : `${item.steps.length} steps`,
      picture: (
        <span className={s.line}>
          {item.steps.slice(0, DOTS).map((x) => (
            <i key={x.id} />
          ))}
        </span>
      ),
    },
    {
      part: 'runs',
      label: 'Runs',
      said: runs.length === 1 ? '1 so far' : `${runs.length} so far`,
      picture: (
        <span className={s.bars}>
          {Array.from({ length: RUNS - dots.length }, (_, i) => (
            <i key={`none${i}`} data-tone="none" />
          ))}
          {dots.map((d) => (
            <i key={d.id} data-tone={d.tone} />
          ))}
        </span>
      ),
    },
    {
      part: 'memory',
      label: 'Memory',
      said: rememberWords(item.remember),
      picture: (
        <span className={s.back}>
          <i style={{ width: `${Math.round(back * 100)}%` }} />
        </span>
      ),
    },
    {
      part: 'limits',
      label: 'Limits',
      said: `${item.limits.minutes} min a run`,
      picture: (
        <svg className={s.clock} viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8" />
          <circle cx="10" cy="10" r="8" pathLength={60} strokeDasharray={`${Math.min(60, Math.max(4, item.limits.minutes))} 60`} />
        </svg>
      ),
    },
  ];
  const onKey = (e: KeyboardEvent): void => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = (parts.findIndex((x) => x.part === part) + by + parts.length) % parts.length;
    onPart(parts[next]!.part);
    row.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div ref={row} className={s.parts} role="tablist" aria-label="Details" onKeyDown={onKey}>
      {parts.map((x) => (
        <button key={x.part} type="button" role="tab" className={s.part} aria-label={x.label} aria-selected={x.part === part} tabIndex={x.part === part ? 0 : -1} onClick={() => onPart(x.part)}>
          <span className={s.picture} aria-hidden="true">
            {x.picture}
          </span>
          <strong>{x.label}</strong>
          <span className={s.said}>{x.said}</span>
        </button>
      ))}
    </div>
  );
}
