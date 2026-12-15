import { useState } from 'react';
import { AUTONOMY_INFO, type Autonomy, TESTS_AT, TESTS_AT_INFO, type TestsAt, planSubscriptionProject } from '@beluga/core/plans/model.js';
import { FormSheet, Popup } from '../components/FormSheet.js';
import { toast, useApp, useBeluga } from '../lib/beluga.js';
import { useMyAgent } from '../lib/agent-words.js';
import { RunsOnLabel } from '../chat/RunsOn.js';
import { AgentRoles, type RoleChoice, rolesInput } from './AgentRoles.js';
import { AutonomyCards, FullAutoBox, fullAutoChange } from './PlanSheets.js';
import { modeChange, projectsOf } from './plans-model.js';
import { usePlanActions, usePlanView, usePlans, useProjectName } from './use-plans.js';
import p from './plans.module.css';
import { agentsAtWork } from '@beluga/core/plans/progress.js';
import { keptAgentWords, picksOfPlan, roleChanges, runsChange } from './plan-settings-model.js';
import { AtOnceRow, useRememberPlanDefaults } from './use-plan-defaults.js';

/**
 * Plan Settings: what New Plan asked, in one place once the plan exists. The projects its tasks run in, shown;
 * how it runs, who plans, builds and checks it (New Plan's own Agents row, Mix Agents and all:
 * any runtime, any model per part) and when its tests run, changed here and saved together.
 * Only what moved is sent, through the plan's own setters (plans.setAutonomy, setFullAuto,
 * setRoleAgent, setParallel, setTestsAt); the toast says what each did. What you save here is how
 * your next plans start too (BLG-1366). Never wait for me (Full Autopilot) sits
 * under the cards when Autopilot is picked, as in How It Runs and New Plan.
 */
export function PlanSettingsSheet({ planId, close }: { planId: string; close: () => void }) {
  const plan = usePlans().plans.find((x) => x.id === planId);
  const view = usePlanView(plan);
  const { api, act } = usePlanActions();
  const { client } = useBeluga();
  const projectName = useProjectName();
  const runtimes = useApp((s) => s.runtimes);
  const mine = useMyAgent();
  // What the plan had when the sheet opened: what Save compares with, so a change made elsewhere meanwhile isn't undone.
  const [was] = useState(() => (plan ? { autonomy: plan.autonomy, full: Boolean(plan.fullAuto), testsAt: plan.testsAt, atOnce: plan.maxParallel, picks: picksOfPlan(plan) as RoleChoice } : undefined));
  const [picks, setPicks] = useState(was?.picks);
  const [mode, setMode] = useState<Autonomy | undefined>(was?.autonomy);
  const [full, setFull] = useState(was?.full ?? false);
  const [testsAt, setTestsAt] = useState<TestsAt | undefined>(was?.testsAt);
  const [atOnce, setAtOnce] = useState(was?.atOnce ?? 1);
  const remember = useRememberPlanDefaults();
  if (!plan || !view || !was || !picks || !mode || !testsAt) return <FormSheet title="Plan Settings" intro="This plan is gone." submitLabel="OK" hideSubmit onSubmit={close} onCancel={close} />;

  const projects = projectsOf(plan).map((id) => projectName(id) ?? 'another project');
  const runs = runsChange(was, { autonomy: mode, full });
  // What changes, in How It Runs' words: Never wait for me on or off alone, else the new way to run.
  const change = !runs ? undefined : 'fullAuto' in runs && mode === was.autonomy ? fullAutoChange(runs.fullAuto) : modeChange(view, mode);
  const roles = roleChanges(rolesInput(was.picks, runtimes, mine), rolesInput(picks, runtimes, mine));
  // A new builder: the milestones already at work keep theirs, said before Save (with how to move one now).
  const milestones = agentsAtWork(view);
  const kept = milestones.length ? keptAgentWords(roles, milestones.map((m) => m.milestone.title)) : keptAgentWords(roles, view.active.filter((t) => t.worktree).map((t) => t.task.title), 'task');
  const dirty = Boolean(runs) || testsAt !== was.testsAt || atOnce !== was.atOnce || roles.length > 0;
  const save = async (): Promise<void> => {
    close();
    const said: string[] = [];
    let ok = true;
    const run = async (fn: () => Promise<unknown>): Promise<void> => {
      const r = await act(fn);
      if (r === undefined) ok = false;
      else if (typeof r === 'string' && r) said.push(r);
    };
    if (runs && 'fullAuto' in runs) await run(async () => (await api.setFullAuto(plan.id, runs.fullAuto)) ?? true);
    else if (runs) await run(async () => (await api.setAutonomy(plan.id, runs.autonomy)) ?? true);
    for (const [role, agent] of roles) await run(() => api.setRoleAgent(plan.id, role, agent));
    if (atOnce !== was.atOnce) await run(async () => (await api.setParallel(plan.id, atOnce)) ?? true);
    if (testsAt !== was.testsAt) {
      await run(async () => (await api.setTestsAt(plan.id, testsAt)) ?? true);
      // The same words as ••• › When to Run Tests.
      said.push(testsAt === 'end' ? 'From now on, milestone checks skip the test suites; they all run once, in the final step' : 'From now on, each milestone’s check runs the full suites once, on its combined work');
    }
    // How it runs is how your next plans start too (agents stay per plan: Settings › Agent picks yours).
    if (ok && (runs || atOnce !== was.atOnce || testsAt !== was.testsAt)) remember({ autonomy: mode, fullAuto: mode === 'autopilot' && full, maxParallel: atOnce, testsAt });
    // One toast (a new one replaces the last): saved, then what each change did.
    if (ok) toast(client, ['Plan settings saved', ...said].join(' · '), 'success');
  };

  return (
    <FormSheet
      title="Plan Settings"
      icon="flag"
      intro={`How “${plan.body?.title ?? plan.draft?.title ?? 'this plan'}” runs and who does each part. Changes apply from now on; work already running keeps its agent.`}
      submitLabel="Save"
      canSubmit={dirty}
      width={600}
      onCancel={close}
      onSubmit={save}
    >
      <div className={p.newPlan}>
        {/* Where its tasks run, and on which computer (only with a computer paired): shown, never changed here (••• › Move To moves it). */}
        <div className={p.newPlanRow}>
          <span className={p.newPlanLabel}>{projects.length > 1 ? 'Projects' : 'Project'}</span>
          {projects.length ? <span translate="no">{projects.join(', ')}</span> : <span className={p.muted}>None yet</span>}
          <RunsOnLabel tip="It runs on the computer it was made on until you move it." />
        </div>
        <div className={p.newPlanLabel} id="plan-runs">
          How it runs
        </div>
        <AutonomyCards value={mode} onChange={setMode} current={plan.autonomy} />
        {mode === 'autopilot' ? <FullAutoBox checked={full} onChange={setFull} /> : null}
        {/* What changes, before Save confirms it (as How It Runs says it). */}
        {change ? (
          <div className={p.modeConfirm} role="status" aria-label="What changes">
            <p>{change.from}</p>
            {change.now ? <p className={p.modeConfirmNow}>{change.now}</p> : null}
          </div>
        ) : (
          <p className={p.newPlanHint}>{AUTONOMY_INFO[mode].hint}.</p>
        )}
        <AtOnceRow value={atOnce} onChange={setAtOnce} />
        <div className={p.newPlanLabel}>Agents</div>
        <AgentRoles project={planSubscriptionProject(plan)} value={picks} onChange={setPicks} />
        {kept ? (
          <p className={p.newPlanHint} role="status">
            {kept}
          </p>
        ) : null}
        <div className={p.newPlanRow}>
          <span className={p.newPlanLabel}>When to run tests</span>
          <Popup label="When to run tests" value={testsAt} options={TESTS_AT.map((t) => ({ value: t, label: TESTS_AT_INFO[t].label }))} onChange={setTestsAt} />
        </div>
        <div className={p.newPlanHint}>{TESTS_AT_INFO[testsAt].hint}.</div>
      </div>
    </FormSheet>
  );
}
