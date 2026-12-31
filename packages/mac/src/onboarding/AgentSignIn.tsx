import { type FormEvent, useState } from 'react';
import type { AgentSignInRun } from '@beluga/shared/agent-installs.js';
import { DotMatrix } from '../components/DotMatrix.js';
import { Button } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { openExternal } from '../lib/system.js';
import s from './agent-install.module.css';
import { useFollowed } from './use-followed.js';

/**
 * Signing in to an agent from its row, with no terminal where the agent allows it (Antigravity): its page opens
 * in your browser and Beluga sees when you're done, or you paste the code the page shows. The others still open
 * their own sign-in in a terminal, and have nothing to show here.
 */

const isGoing = (r: AgentSignInRun): boolean => r.state !== 'done' && r.state !== 'failed';

export interface AgentSignIns {
  readonly runOf: (id: string) => AgentSignInRun | undefined;
  readonly going: (id: string) => boolean;
  readonly start: (id: string) => void;
  readonly step: (id: string, step: { code?: string; useCode?: true; stop?: true }) => void;
}

/** The sign-ins on the page's computer. `ended`: one just finished, so the agents are asked again. */
export function useAgentSignIns(ended: () => unknown): AgentSignIns {
  const api = useApi();
  const { client } = useBeluga();
  const { runs, look } = useFollowed<AgentSignInRun>(() => api.workbench.agentSignIns(), isGoing, ended);
  const failed = (err: unknown): void => toast(client, err instanceof Error ? err.message : String(err), 'error');
  const runOf = (id: string): AgentSignInRun | undefined => runs.find((r) => r.id === id);
  return {
    runOf,
    going: (id) => Boolean(runOf(id) && isGoing(runOf(id)!)),
    start: (id) => void api.workbench.agentSignIn(id).then(look, failed),
    step: (id, step) => void api.workbench.agentSignInStep(id, step).then(look, failed),
  };
}

export function AgentSignInLine({ id, signIns }: { readonly id: string; readonly signIns: AgentSignIns }) {
  const [code, setCode] = useState('');
  const run = signIns.runOf(id);
  if (!run || run.state === 'done') return null;
  const paste = (e: FormEvent): void => {
    e.preventDefault();
    if (!code.trim()) return;
    signIns.step(id, { code: code.trim() });
    setCode('');
  };
  const quiet = (label: string, onClick: () => void) => (
    <button type="button" className={s.quiet} onClick={onClick}>
      {label}
    </button>
  );
  if (run.state === 'failed') {
    return (
      <span className={s.install}>
        <span className={s.error} role="alert">
          {run.error}
        </span>
      </span>
    );
  }
  const words = { browser: 'Finish signing in on the page in your browser.', opening: 'Getting the sign-in page…', code: 'Sign in on the page in your browser, then paste the code it shows.', checking: 'Signing in…' }[run.state];
  return (
    <span className={s.install}>
      <span className={s.line} role="status">
        {run.state === 'code' ? null : <DotMatrix size={12} />}
        <span className={s.step}>{words}</span>
      </span>
      {run.state === 'code' ? (
        <form className={s.codeForm} onSubmit={paste}>
          <input className={s.code} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code" aria-label="Sign-in code" autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} />
          <Button size="small" type="submit" disabled={!code.trim()}>
            Continue
          </Button>
        </form>
      ) : null}
      <span className={s.line}>
        {run.state === 'browser' ? quiet('Use a Code Instead', () => signIns.step(id, { useCode: true })) : null}
        {run.url ? quiet('Open the Page Again', () => void openExternal(run.url!)) : null}
        {quiet('Cancel', () => signIns.step(id, { stop: true }))}
      </span>
    </span>
  );
}

/** Sign In on its own, where there's no row of the agent (a run that stopped because nobody is signed in). */
export function SignInHere({ runtime }: { readonly runtime: string }) {
  const api = useApi();
  const signIns = useAgentSignIns(() => api.workbench.checkAgents().catch(() => undefined));
  const ready = useApp((st) => st.runtimes.find((r) => r.id === runtime)?.state === 'ready');
  if (ready && signIns.runOf(runtime)?.state === 'done') return null;
  return (
    <>
      {signIns.going(runtime) ? null : (
        <Button size="small" icon="person" onClick={() => signIns.start(runtime)} title="Sign in here, then Continue">
          Sign In
        </Button>
      )}
      <AgentSignInLine id={runtime} signIns={signIns} />
    </>
  );
}
