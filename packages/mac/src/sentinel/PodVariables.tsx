import { useEffect, useState } from 'react';
import { FormSheet } from '../components/FormSheet.js';
import { useSentinelActions } from './use-sentinel.js';
import { VariableRows } from './VariablesCard.js';
import s from './variables-card.module.css';

/** The pod's variables (docs/sentinel-bots.md): every whale of yours gets them. Values go in and never come back out. */
export function PodVariablesSheet({ close }: { readonly close: () => void }) {
  const { api, act } = useSentinelActions();
  const [names, setNames] = useState<readonly string[]>();
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState<string>();
  useEffect(() => {
    let alive = true;
    api.podEnvGet().then(
      (got) => alive && setNames(got),
      (err: unknown) => alive && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      alive = false;
    };
  }, [api]);
  const save = async (key: string, value: string | null): Promise<boolean> => {
    const next = await act(() => api.podEnvSet(key, value));
    if (next) setNames(next);
    return next !== undefined;
  };
  return (
    <FormSheet
      title="Pod Variables"
      icon="sentinel"
      intro="Every whale on this computer can use these. They win over a project’s variables and yours. A variable a whale holds itself wins over these."
      submitLabel="Done"
      hideSubmit
      cancelLabel="Done"
      onSubmit={close}
      onCancel={close}
    >
      <div className={s.root} data-testid="pod-variables">
        {error ? <p className={s.line}>{error}</p> : null}
        {names ? <VariableRows names={names} save={save} remove={setAsking} hint="Stays on this computer, hidden. Whales use it by its name." replaces={(name) => `Takes the place of the pod’s ${name}`} /> : null}
        {asking ? (
          <div className={s.asking} role="alert">
            <p>Remove {asking}? Your whales stop getting it, and Beluga forgets the value.</p>
            <button type="button" className={s.quiet} onClick={() => setAsking(undefined)}>
              Keep
            </button>
            <button type="button" className={s.save} onClick={() => void save(asking, null).then((ok) => ok && setAsking(undefined))}>
              Remove
            </button>
          </div>
        ) : null}
        <p className={s.line}>Whales on a factory use the variables there, and a whale a friend shares with you never gets these.</p>
      </div>
    </FormSheet>
  );
}
