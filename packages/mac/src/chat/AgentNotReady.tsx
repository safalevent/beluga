import { isFixedRuntime } from '@beluga/shared/agent-runtimes.js';
import { Button } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { AgentInstallLine } from '../onboarding/AgentInstall.js';
import { AgentSignInLine } from '../onboarding/AgentSignIn.js';
import { CopyCommand, useAgents } from '../onboarding/AgentsStep.js';
import { fixLabel } from '../onboarding/agent-setup.js';
import p from '../onboarding/onboarding.module.css';
import s from './picker.module.css';

/** An agent in the picker that can't be used yet: why, and its one fix right there (Install, Sign In, Set Up…). It's asked about again while you look, so it turns ready by itself. */
export function AgentNotReady({ runtime, label, why }: { readonly runtime: string; readonly label: string; readonly why?: string | undefined }) {
  const { rows, act, installs, signIns } = useAgents();
  const state = useApp((st) => st.runtimes.find((r) => r.id === runtime)?.state);
  const row = rows.find((r) => r.id === runtime);
  const run = installs.runOf(runtime);
  // An ACP agent of yours has no row there: signing in is what's left to do from here.
  const signIn = !isFixedRuntime(runtime) && state === 'signed_out';
  return (
    <div className={s.notReady}>
      <div className={s.why}>{row?.detail || why || `${label} isn’t ready yet.`}</div>
      {row?.fix === 'install' ? <AgentInstallLine id={runtime} installs={installs} command={<CopyCommand className={p.agentCommand} runtime={runtime} />} /> : null}
      {row?.fix === 'sign_in' || signIn ? <AgentSignInLine id={runtime} signIns={signIns} /> : null}
      {signIns.going(runtime) ? null : row?.fix && run?.state !== 'running' ? (
        <Button size="small" onClick={() => act(row)}>
          {row.fix === 'install' && run?.state === 'failed' ? 'Try Again' : fixLabel(row)}
        </Button>
      ) : signIn ? (
        <Button size="small" onClick={() => signIns.start(runtime)}>
          Sign In
        </Button>
      ) : null}
    </div>
  );
}
