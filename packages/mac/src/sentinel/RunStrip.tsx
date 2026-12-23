import type { SentinelState } from '@beluga/core/sentinel/model.js';
import { Tip } from '../components/ui.js';
import { AHEAD_HOURS, BACK_HOURS, stripOf } from './run-strip.js';
import type { SentinelActions } from './use-sentinel.js';
import s from './list.module.css';

const pct = (x: number): string => `${(x * 100).toFixed(3)}%`;

/** The day at a glance (run-strip.ts): what ran, what went wrong, what comes next. A mark opens its run, or the sentinel that runs then. */
export function RunStrip({ state, now, a }: { state: SentinelState; now: number; a: SentinelActions }) {
  const strip = stripOf(state, now);
  if (!strip.ran && !strip.ahead) return null;
  return (
    <section className={s.strip} aria-label={`The last ${BACK_HOURS} hours and the next ${AHEAD_HOURS}`}>
      <div className={s.stripHead}>
        <span>
          <strong>{strip.ran}</strong> {strip.ran === 1 ? 'run' : 'runs'} in the last {BACK_HOURS} hours
        </span>
        {strip.failed ? (
          <span className={s.stripBad}>
            <strong>{strip.failed}</strong> failed
          </span>
        ) : null}
        <span className={s.grow} />
        <span>
          <strong>{strip.ahead}</strong> in the next {AHEAD_HOURS}
        </span>
      </div>
      <div className={s.stripBody}>
        {strip.ticks.map((t) => (
          <span key={t.x} className={s.tick} style={{ left: pct(t.x) }} aria-hidden="true">
            <i>{t.label}</i>
          </span>
        ))}
        <span className={s.stripNow} style={{ left: pct(strip.now) }} aria-hidden="true">
          <i>Now</i>
        </span>
        {strip.slots.map((slot) => (
          <span key={slot.at} className={s.slot} style={{ left: pct(slot.x) }}>
            {slot.more ? <span className={s.slotMore}>+{slot.more}</span> : null}
            {slot.marks.map((m) => (
              <Tip key={m.key} label={m.label}>
                <button type="button" className={s.mark} data-tone={m.tone} data-live={m.live || undefined} aria-label={m.label} onClick={() => (m.runId ? a.openRun(m.runId) : a.open(m.sentinelId))} />
              </Tip>
            ))}
          </span>
        ))}
      </div>
    </section>
  );
}
