import { runtimeMark } from '@beluga/shared/agent-marks.js';
import type { RuntimeState } from '@beluga/shared/agent-runtimes.js';
import { EFFORTS, START_MODES } from '@beluga/shared/settings-schema.js';
import { WRITING_STYLES, WRITING_STYLE_INFO } from '@beluga/shared/writing-style.js';
import { agentChoices, agentForChoice, choiceForAgent } from '@beluga/ui/agent-choice.js';
import { EFFORT_INFO, agentEntries, modelInfo, myModel, myRuntime, setMyAgent } from '../chat/ModelPicker.js';
import { MODE_INFO } from '../chat/compose-mode.js';
import { Icon } from '../components/Icon.js';
import { Button, Dot } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { CopyCommand, LOCAL_MODELS_ID, useAgents } from '../onboarding/AgentsStep.js';
import { AgentInstallLine } from '../onboarding/AgentInstall.js';
import { AgentSignInLine } from '../onboarding/AgentSignIn.js';
import { fixLabel } from '../onboarding/agent-setup.js';
import { AcpAgentsSettings } from './AcpAgentsSettings.js';
import { ChangeFilesRow, PodLooksRow, StartThreadsRow } from './AgentThreadsSettings.js';
import { AutopilotWaitSettings } from './AutopilotWaitSettings.js';
import { LocalModelsSettings } from './LocalModelsSettings.js';
import { MacPermissions } from './MacPermissions.js';
import { McpSettings } from './McpSettings.js';
import { PlanDefaultsSettings } from './PlanDefaultsSettings.js';
import { SubscriptionsSettings } from './SubscriptionsSettings.js';
import { UsageLimitSettings } from './UsageLimitSettings.js';
import { Group, Row, Select, Switch } from './settings-controls.js';
import s from './settings.module.css';

const TONE: Record<RuntimeState, 'ok' | 'warn' | 'muted'> = { ready: 'ok', signed_out: 'warn', missing: 'muted', no_endpoint: 'muted' };

/**
 * Your agents (BLG-507): each one Beluga can run with where it stands on this Mac, and its one fix
 * (Sign In, Install Codex, Set Up…); Check Again asks them all now. The same rows as onboarding's.
 */
function AgentsGroup({ mine }: { mine: string }) {
  const api = useApi();
  const { rows, checking, check, act, installs, signIns } = useAgents();
  // Your other subscriptions too (the group below): Terminal says to press it after signing in to one.
  const checkAll = (): void => {
    void check();
    void api.subscriptions.check().catch(() => undefined);
  };
  return (
    <Group title="Your agents">
      {rows.map((row) => (
        <div key={row.id} className={s.row} data-testid={`settings-agent-${row.id}`}>
          <Icon name={runtimeMark(row.id)} size={18} />
          <div className={s.rowText}>
            <div className={s.rowLabel}>
              {row.label}
              {row.id === mine && row.state === 'ready' ? <span className={s.agentYours}> · yours</span> : null}
            </div>
            <div className={s.rowDetail}>
              {row.detail}
              {row.fix === 'install' ? <AgentInstallLine id={row.id} installs={installs} command={<CopyCommand className={s.agentCommand} runtime={row.id} />} /> : null}
              {row.fix === 'sign_in' ? <AgentSignInLine id={row.id} signIns={signIns} /> : null}
            </div>
          </div>
          <div className={s.control}>
            <Dot tone={row.state ? TONE[row.state] : 'muted'} />
            {installs.runOf(row.id)?.state === 'running' && row.fix === 'install' ? 'Installing' : row.words}
            {row.fix && !(row.fix === 'install' && installs.runOf(row.id)?.state === 'running') && !(row.fix === 'sign_in' && signIns.going(row.id)) ? (
              <Button size="small" onClick={() => act(row)}>
                {row.fix === 'install' && installs.runOf(row.id)?.state === 'failed' ? 'Try Again' : fixLabel(row)}
              </Button>
            ) : null}
          </div>
        </div>
      ))}
      <Row label="Signed in or installed one just now?">
        <Button variant="quiet" icon="refresh" disabled={checking} onClick={checkAll}>
          {checking ? 'Checking…' : 'Check Again'}
        </Button>
      </Row>
    </Group>
  );
}

/**
 * Settings › Agent › Your Agent (BLG-497): one pick of runtime and model, for every conversation
 * that picked none of its own and for @you; how hard it thinks (only the levels its model takes),
 * and how it works.
 */
export function AgentPane() {
  const api = useApi();
  const state = useApp((st) => st);
  const p = state.prefs;
  const runtime = myRuntime(p);
  const model = myModel(p);
  const choices = agentChoices(state.runtimes, state.models);
  // A model its runtime doesn't list (yet) takes every level.
  const efforts = new Set<string>(modelInfo(state, runtime, model)?.efforts ?? EFFORTS);
  const effortOptions = EFFORTS.filter((e) => efforts.has(e) || e === p.effort);
  return (
    <>
      <Group>
        <Row label="Your agent" detail="For new chats, and when friends write @you. A chat or a project can pick another.">
          <Select
            label="Your agent"
            value={choiceForAgent({ runtime, label: '', ...(model ? { model } : {}) })}
            onChange={(v) => {
              const ref = agentForChoice(v, state.runtimes);
              setMyAgent(api, ref.runtime, ref.label, ref.model ?? '');
            }}
            options={agentEntries(choices)}
            placeholder={choices.find((c) => c.runtime === runtime)?.group ?? runtime}
          />
        </Row>
        <Row label="Thinking effort" detail={efforts.size < EFFORTS.length ? 'Only the levels this model takes.' : undefined}>
          <Select label="Effort" value={p.effort ?? ''} onChange={(v) => void api.session.setPrefs({ effort: (v || null) as (typeof EFFORTS)[number] | null })} options={[{ value: '', label: 'Auto', description: 'Your agent decides, case by case' }, ...effortOptions.map((e) => ({ value: e, label: EFFORT_INFO[e].label, description: EFFORT_INFO[e].detail, ...(efforts.has(e) ? {} : { disabled: true }) }))]} />
        </Row>
        <Row label="Start new work in">
          <Select
            label="Start new work in"
            value={p.startMode}
            onChange={(v) => void api.session.setPrefs({ startMode: v })}
            options={START_MODES.filter((m) => m !== 'tasks' || state.plans.enabled || p.startMode === 'tasks').map((m) => ({ value: m, label: MODE_INFO[m].label, description: m === 'tasks' ? `${MODE_INFO[m].hint}. A new chat plans first` : MODE_INFO[m].hint }))}
          />
        </Row>
        <Row label="Writing style" detail="How your agents write in English. Your own instructions win.">
          <Select
            label="Writing style"
            value={p.writingStyle}
            onChange={(v) => void api.session.setPrefs({ writingStyle: v })}
            options={WRITING_STYLES.map((s) => ({ value: s, label: WRITING_STYLE_INFO[s].label, description: WRITING_STYLE_INFO[s].description }))}
          />
        </Row>
        <Row label="Ask before running commands" detail="Secrets stay blocked either way.">
          <Switch label="Self approval" on={p.selfApproval === 'ask'} onChange={(v) => void api.session.setPrefs({ selfApproval: v ? 'ask' : 'never' })} />
        </Row>
        <ChangeFilesRow />
        <StartThreadsRow />
        <PodLooksRow />
      </Group>
      <MacPermissions />
      <AutopilotWaitSettings />
      <PlanDefaultsSettings />
      <UsageLimitSettings />
    </>
  );
}

/** Settings › Agent › Agents & Accounts: what Beluga can run with here, signed in to what, and the servers it uses. */
export function AgentAccountsPane() {
  const mine = useApp((st) => myRuntime(st.prefs));
  return (
    <>
      <AgentsGroup mine={mine} />
      <SubscriptionsSettings />
      <McpSettings />
      <div id={LOCAL_MODELS_ID}>
        <LocalModelsSettings />
      </div>
      <AcpAgentsSettings />
    </>
  );
}
