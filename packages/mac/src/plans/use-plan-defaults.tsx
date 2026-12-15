import { useMemo } from 'react';
import { PARALLEL_CHOICES, type PlanDefaults, parallelWarning, parallelWords, planDefaultsOf, withPlanDefaults } from '@beluga/shared/plan-defaults.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Popup } from '../components/FormSheet.js';
import p from './plans.module.css';

/**
 * How you plan (BLG-1366): the defaults every new plan starts from, as the Mac shows them, and how
 * a choice you save (New Plan, Plan Settings, Settings › Plans) becomes them. Only your own picks
 * here change them: an agent's tool call never does.
 */
export function usePlanDefaults(): PlanDefaults {
  const saved = useApp((s) => s.prefs.planDefaults);
  return useMemo(() => planDefaultsOf(saved), [saved]);
}

/** Save `change` into your defaults (nothing is sent when it changes nothing). */
export function useRememberPlanDefaults(): (change: Partial<PlanDefaults>) => void {
  const api = useApi();
  const saved = useApp((s) => s.prefs.planDefaults);
  return (change) => {
    const was = planDefaultsOf(saved);
    const next = withPlanDefaults(saved, change);
    if ((Object.keys(next) as (keyof PlanDefaults)[]).every((k) => next[k] === was[k])) return;
    void api.session.setPrefs({ planDefaults: next });
  };
}

/** The picks for milestones at once: the usual ones, and `current` when it is another number. */
export function parallelOptions(current: number, unit: 'milestone' | 'task' = 'milestone'): { value: string; label: string }[] {
  const all = PARALLEL_CHOICES.includes(current) ? PARALLEL_CHOICES : [...PARALLEL_CHOICES, current].sort((a, b) => a - b);
  return all.map((n) => ({ value: String(n), label: parallelWords(n, unit) }));
}

/** “At once” in New Plan and Plan Settings: the picker, and the warning when it is a lot. */
export function AtOnceRow({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const warning = parallelWarning(value);
  return (
    <>
      <div className={p.newPlanRow}>
        <span className={p.newPlanLabel}>At once</span>
        <Popup label="Milestones at once" value={String(value)} options={parallelOptions(value)} onChange={(v) => onChange(Number(v))} />
      </div>
      <div className={p.newPlanHint} role={warning ? 'alert' : undefined}>
        {warning ?? 'How many milestones work side by side. The rest wait their turn.'}
      </div>
    </>
  );
}
