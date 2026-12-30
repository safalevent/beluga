import { useState } from 'react';
import { cronProblem, cronSentence } from '@beluga/core/sentinel/cron.js';
import type { ScheduleTrigger } from '@beluga/core/sentinel/model.js';
import { TextInput } from '../components/FormSheet.js';
import { useDraft } from './use-draft.js';
import s from './sentinel.module.css';

/** A schedule as a cron expression, for the times the simple choices can't say. One that never runs is not kept. */
export function CronField({ t, set }: { t: ScheduleTrigger; set: (next: ScheduleTrigger) => void }) {
  const [problem, setProblem] = useState<string>();
  const draft = useDraft(t.cron ?? '', (v) => {
    const next = v.trim().replace(/\s+/g, ' ');
    const why = cronProblem(next);
    setProblem(why);
    if (!why && next !== t.cron) set({ ...t, cron: next });
  });
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Cron</span>
        <TextInput className={s.shortField} value={draft.text} onChange={draft.change} onBlur={draft.flush} mono invalid={Boolean(problem)} placeholder="30 9 * * 1-5" aria-label="Cron expression" />
      </div>
      <p className={s.hint} role="status">
        {problem ?? `${cronSentence(t.cron)}, in local time. Minute, hour, day of the month, month, day of the week.`}
      </p>
    </>
  );
}
