import { AUTONOMIES, AUTONOMY_INFO, FULL_AUTOPILOT_INFO, TESTS_AT, TESTS_AT_INFO } from '@beluga/core/plans/model.js';
import { parallelWarning } from '@beluga/shared/plan-defaults.js';
import { useApp } from '../lib/beluga.js';
import { parallelOptions, usePlanDefaults, useRememberPlanDefaults } from '../plans/use-plan-defaults.js';
import { Group, Row, Select } from './settings-controls.js';

/** How it runs as one pick: the three ways, and Full Autopilot as a fourth (Autopilot, Never wait for me). */
const FULL = 'full';

/**
 * Settings › Agent › Plans (BLG-1366): how every new plan starts, wherever you make it (New Plan, a
 * project's home, a chat, the phone, another computer of yours). New Plan and Plan Settings save
 * what you pick there into these, so your next plan runs the way your last one did.
 */
export function PlanDefaultsSettings() {
  const on = useApp((s) => s.plans.enabled);
  const d = usePlanDefaults();
  const remember = useRememberPlanDefaults();
  if (!on) return null;
  const runs = d.autonomy === 'autopilot' && d.fullAuto ? FULL : d.autonomy;
  const warning = parallelWarning(d.maxParallel);
  return (
    <Group title="Plans">
      <Row label="How new plans run" detail="Every new plan starts this way. New Plan and Plan Settings change it when you save there.">
        <Select
          label="How new plans run"
          value={runs}
          onChange={(v) => remember(v === FULL ? { autonomy: 'autopilot', fullAuto: true } : { autonomy: v as (typeof AUTONOMIES)[number], fullAuto: false })}
          options={[...AUTONOMIES.map((a) => ({ value: a as string, label: AUTONOMY_INFO[a].label, description: AUTONOMY_INFO[a].summary })), { value: FULL, label: FULL_AUTOPILOT_INFO.label, description: FULL_AUTOPILOT_INFO.summary }]}
        />
      </Row>
      <Row label="Milestones at once" detail={warning ?? 'How many milestones work side by side. The rest wait their turn.'}>
        <Select label="Milestones at once" value={String(d.maxParallel)} onChange={(v) => remember({ maxParallel: Number(v) })} options={parallelOptions(d.maxParallel)} />
      </Row>
      <Row label="When to run tests" detail={`${TESTS_AT_INFO[d.testsAt].hint}.`}>
        <Select label="When to run tests" value={d.testsAt} onChange={(v) => remember({ testsAt: v })} options={TESTS_AT.map((t) => ({ value: t, label: TESTS_AT_INFO[t].label }))} />
      </Row>
    </Group>
  );
}
