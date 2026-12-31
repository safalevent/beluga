import { useEffect, useState } from 'react';
import { DotMatrix } from '../components/DotMatrix.js';
import { Icon } from '../components/Icon.js';
import { Button } from '../components/ui.js';
import { useApi } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import { openExternal } from '../lib/system.js';
import s from './add-project.module.css';

type Program = Awaited<ReturnType<ReturnType<typeof useApi>['git']['program']>>;

export interface GitHere {
  /** Undefined until it's known. */
  readonly program: Program | undefined;
  readonly set: (program: Program) => void;
}

/** Whether git is on the computer Beluga runs on, asked as `open` turns true and, while it's missing, each time you come back to the window. */
export function useGitProgram(open: boolean): GitHere {
  const api = useApi();
  const [program, set] = useState<Program | undefined>();
  const missing = program?.here === false;
  useEffect(() => {
    if (!open) return;
    let alive = true;
    // Can't tell (an older Beluga there): nothing is said, and making the project says why.
    const ask = (): void => void api.git.program().then((p) => alive && set(p), () => undefined);
    if (!missing) ask();
    else window.addEventListener('focus', ask);
    return () => {
      alive = false;
      window.removeEventListener('focus', ask);
    };
  }, [api, open, missing]);
  return { program, set };
}

/** Git isn't here: one line saying so, with Install Git (or its page, where Beluga can't install it). */
export function GitMissing({ git }: { git: GitHere }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const { program } = git;
  if (!program || program.here) return null;
  const install = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      git.set(await api.git.install());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={s.gitMissing}>
      <Icon name="download" size={14} />
      <span className={s.itemText}>
        <span className={s.itemName}>Git isn’t on {thisComputer()} yet</span>
        <span className={error ? s.itemError : s.gitWhy} role={error ? 'alert' : undefined}>
          {error ?? (busy ? 'Windows may ask you to allow it. This can take a few minutes.' : 'Beluga needs it to make projects and worktrees.')}
        </span>
      </span>
      {error || !program.install ? (
        <Button size="small" onClick={() => void openExternal(program.url)}>
          Get Git
        </Button>
      ) : null}
      {program.install ? (
        <Button size="small" disabled={busy} onClick={() => void install()}>
          {busy ? <DotMatrix size={12} /> : null} {busy ? 'Installing…' : error ? 'Try Again' : 'Install Git'}
        </Button>
      ) : null}
    </div>
  );
}
