import { motion } from 'motion/react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { runtimeMark } from '@beluga/shared/agent-marks.js';
import type { RuntimeChoice } from '@beluga/shared/agent-runtimes.js';
import { myModel, myRuntime, setMyAgent } from '../chat/ModelPicker.js';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { oneAtATime } from '../lib/one-at-a-time.js';
import { everyWhileShown } from '../lib/window-active.js';
import { AGENT_RECHECK_MS, type AgentRow, INSTALLS, agentRows, awaitingAgent, fixLabel, pickDefault, shownAgents } from './agent-setup.js';
import { AgentInstallLine, type AgentInstalls, useAgentInstalls } from './AgentInstall.js';
import { AgentSignInLine, type AgentSignIns, useAgentSignIns } from './AgentSignIn.js';
import { Rise, SPRING, Words } from './fx.js';
import { useGuide } from './guide.js';
import s from './onboarding.module.css';

/** Where Settings › Agent keeps its local models (Settings.tsx), to scroll to. */
export const LOCAL_MODELS_ID = 'settings-local-models';

/**
 * Your agents as this Mac has them (BLG-507): asked when shown, again when you come back to the
 * window (from Terminal's sign-in, say), and every few seconds on their own while one is still
 * missing or signed out (Codex installed from Beluga's own terminal never leaves the window), with
 * Check Again for the rest; and what each row's button does: sign in (in Terminal), install Codex or
 * OpenCode here (AgentInstall.tsx), or set up a local model (Settings › Agent).
 */
export function useAgents(): { rows: AgentRow[]; checking: boolean; checked: boolean; check: () => Promise<readonly RuntimeChoice[] | undefined>; act: (row: AgentRow) => void; installs: AgentInstalls; signIns: AgentSignIns } {
  const api = useApi();
  const { ui } = useBeluga();
  const runtimes = useApp((st) => st.runtimes);
  const [checked, setChecked] = useState(false);
  const [checking, setChecking] = useState(false);
  // Quiet: the looks on its own don't turn Check Again into "Checking…" every few seconds.
  const look = useCallback(
    async (quiet: boolean): Promise<readonly RuntimeChoice[] | undefined> => {
      if (!quiet) setChecking(true);
      try {
        return await api.workbench.checkAgents();
      } catch {
        return undefined;
      } finally {
        if (!quiet) setChecking(false);
        setChecked(true);
      }
    },
    [api],
  );
  const check = useCallback(() => look(false), [look]);
  useEffect(() => {
    void check();
    const again = (): void => void check();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [check]);
  const rows = agentRows(runtimes, checked);
  const awaiting = awaitingAgent(rows);
  // While it can be seen, behind Terminal too (where you're installing or signing in).
  // One check at a time (BLG-1322): a slow check isn't asked again behind itself.
  useEffect(() => (awaiting ? everyWhileShown(oneAtATime(() => look(true)), AGENT_RECHECK_MS) : undefined), [awaiting, look]);
  const installs = useAgentInstalls(check);
  const signIns = useAgentSignIns(check);
  const act = (row: AgentRow): void => {
    if (row.fix === 'sign_in') signIns.start(row.id);
    else if (row.fix === 'install') installs.install(row.id);
    else if (row.fix === 'set_up') {
      ui.patch({ settings: 'agents' });
      setTimeout(() => document.getElementById(LOCAL_MODELS_ID)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 120);
    }
  };
  return { rows, checking, checked, check, act, installs, signIns };
}

/** An agent's install command (Codex's, OpenCode's npm one, or `command`: an ACP agent's), a tap to copy. */
export function CopyCommand({ className, runtime = 'codex', command: given }: { readonly className?: string; readonly runtime?: string; readonly command?: string }) {
  const [copied, setCopied] = useState(false);
  const command = given ?? INSTALLS[runtime]?.command;
  if (!command) return null;
  return (
    <button
      type="button"
      className={className}
      aria-label={`Copy ${command}`}
      onClick={() => {
        void copyText(command);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }}
    >
      <code>{command}</code>
      <Icon name={copied ? 'check' : 'copy'} size={11} />
    </button>
  );
}

/** One agent: the ready ones are a choice, the others say what's missing with its one fix beside it. */
function AgentLine({ row, on, installs, signIns, onChoose, onFix }: { readonly row: AgentRow; readonly on: boolean; readonly installs: AgentInstalls; readonly signIns: AgentSignIns; readonly onChoose: () => void; readonly onFix: () => void }) {
  const ready = row.state === 'ready';
  const words = (
    <>
      <Icon name={runtimeMark(row.id)} size={22} className={s.agentMark} />
      <span className={s.rowText}>
        <span className={s.rowLabel}>{row.label}</span>
        <span className={s.rowDetail}>{row.detail}</span>
        {row.fix === 'install' ? <AgentInstallLine id={row.id} installs={installs} command={<CopyCommand className={s.agentCommand} runtime={row.id} />} /> : null}
        {row.fix === 'sign_in' ? <AgentSignInLine id={row.id} signIns={signIns} /> : null}
      </span>
    </>
  );
  if (ready) {
    return (
      <button type="button" role="radio" aria-checked={on} aria-label={row.label} className={cx(s.row, s.option)} onClick={onChoose}>
        <span className={s.radio}>{on ? <motion.span layoutId="agent-on" className={s.radioOn} transition={SPRING} /> : null}</span>
        {words}
      </button>
    );
  }
  return (
    <div className={s.row}>
      {words}
      {row.fix && !(row.fix === 'install' && installs.runOf(row.id)?.state === 'running') && !(row.fix === 'sign_in' && signIns.going(row.id)) ? (
        <button type="button" className={s.rowButton} onClick={onFix}>
          {row.fix === 'install' && installs.runOf(row.id)?.state === 'failed' ? 'Try Again' : fixLabel(row)}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Onboarding's agent step: the agents ready on this computer, the first one already picked as yours
 * (Claude Code before Codex before a local model, or the one you had). The rest wait under one line.
 * With none ready it offers Claude's sign-in, the one that comes with Beluga, and lets you go on.
 */
export function AgentsStep() {
  const api = useApi();
  const prefs = useApp((st) => st.prefs);
  const mine = myRuntime(prefs);
  const { rows, checking, checked, check, act, installs, signIns } = useAgents();
  const [more, setMore] = useState(false);
  // The first ready agent picks yours, once; after that only you do. With none ready yet, it waits:
  // Codex turning ready while you're here becomes yours.
  const picked = useRef(false);
  const choose = (row: AgentRow): void => {
    picked.current = true;
    setMyAgent(api, row.id, row.label, row.id === mine ? myModel(prefs) : '');
  };
  useEffect(() => {
    // Only once every agent has been asked (before that, one listed as running may not be signed in).
    if (picked.current || checking || !checked) return;
    const to = pickDefault(rows, mine);
    if (!to) return;
    picked.current = true;
    if (to !== mine) choose(rows.find((r) => r.id === to)!);
  });
  const { ready, first, rest } = shownAgents(rows);
  useGuide({ says: !checked ? 'Having a look around…' : !ready.length ? 'I need a brain first.' : ready.length === 1 ? 'Found one!' : 'So many friends!', ...(checked && ready.length ? { cheer: mine } : {}) });
  const line = (row: AgentRow): ReactNode => <AgentLine key={row.id} row={row} on={row.id === mine} installs={installs} signIns={signIns} onChoose={() => choose(row)} onFix={() => act(row)} />;
  const title = !checked ? 'Looking for your agents…' : ready.length === 0 ? 'Sign in to your agent.' : ready.length === 1 ? `${ready[0]!.label} is ready.` : 'Pick your agent.';
  return (
    <div className={s.narrow}>
      <h2 className={s.title}>
        <Words key={title} text={title} />
      </h2>
      <Rise delay={0.15} className={s.body}>
        {!checked || ready.length
          ? 'The agent is the AI that does the work. Beluga uses the ones you already have.'
          : 'The agent is the AI that does the work. Claude comes with Beluga: sign in once with your account.'}
      </Rise>
      {checked ? (
        <>
          <Rise delay={0.25} className={s.card}>
            <div role={ready.length ? 'radiogroup' : undefined} aria-label={ready.length ? 'Your agent' : undefined}>
              {first.map(line)}
            </div>
            {rest.length && more ? rest.map(line) : null}
            {rest.length && !more ? (
              <button type="button" className={cx(s.row, s.moreRow)} onClick={() => setMore(true)}>
                {ready.length ? 'Set up another agent' : 'Use a different agent'} <Icon name="chevronDown" size={12} />
              </button>
            ) : null}
          </Rise>
          <Rise delay={0.4} className={s.foot}>
            {more || !ready.length ? (
              <button type="button" className={s.textLink} disabled={checking} onClick={() => void check()}>
                <Icon name="refresh" size={12} /> {checking ? 'Checking…' : 'Check Again'}
              </button>
            ) : ready.length > 1 ? (
              'Any chat can use a different one.'
            ) : null}
          </Rise>
        </>
      ) : null}
    </div>
  );
}
