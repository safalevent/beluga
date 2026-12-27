import { type ClipboardEvent, type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { type Sentinel, type StepProject, sameProject } from '@beluga/core/sentinel/model.js';
import { type SentinelEnvNames, envKeyProblem, parseEnvText } from '@beluga/shared/env-vars.js';
import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { useApp } from '../lib/beluga.js';
import { openSheet, useSheet } from '../lib/sheets.js';
import { PickMenu } from '../tasks/PickMenu.js';
import { picksProject } from './step-parts.js';
import { useSentinelActions } from './use-sentinel.js';
import s from './variables-card.module.css';

/**
 * The variables a sentinel holds itself (docs/sentinel-bots.md): a name and a hidden value a row,
 * and one quiet row to add another. Values go in and never come back out. Plain rows: what is
 * around them is the page's.
 */
export function VariablesCard({ item }: { readonly item: Sentinel }) {
  const { api, act } = useSentinelActions();
  const [names, setNames] = useState<SentinelEnvNames>();
  // Read again when the pod's variables close: they are among what it can use.
  const podOpen = useSheet()?.kind === 'pod_env';
  const usesKey = JSON.stringify(item.uses ?? []);
  useEffect(() => {
    let alive = true;
    api.envGet(item.id).then(
      (got) => alive && setNames(got),
      () => alive && setNames({ own: [], yours: [] }),
    );
    return () => {
      alive = false;
    };
  }, [api, item.id, item.projectId, usesKey, podOpen]);
  const save = useCallback(
    async (key: string, value: string | null): Promise<boolean> => {
      const next = await act(() => api.envSet(item.id, key, value));
      if (next) setNames(next);
      return next !== undefined;
    },
    [act, api, item.id],
  );
  const remove = (key: string): void =>
    openSheet({
      kind: 'confirm',
      title: `Remove ${key}?`,
      message: 'What it runs stops getting it. Beluga forgets the value, so keep a copy if you need one.',
      confirm: 'Remove',
      destructive: true,
      run: () => void save(key, null),
    });
  if (!names) return null;
  if (names.livesOn) return <p className={s.line}>I live on {names.livesOn} and use the variables there. An admin sets them on the factory’s page.</p>;
  return (
    <div className={s.root} data-testid="sentinel-variables">
      <Projects item={item} names={names} />
      <VariableRows names={names.own} save={save} remove={remove} hint="Stays on this computer, hidden. I use it by its name." replaces={(name) => `Takes the place of the ${name} I have`} />
    </div>
  );
}

interface VariableRowsProps {
  readonly names: readonly string[];
  readonly save: (key: string, value: string) => Promise<boolean>;
  readonly remove: (key: string) => void;
  readonly hint: string;
  readonly replaces: (name: string) => string;
}

/** Names with their values hidden, a row each, and the quiet row to add one: a whale's own, and the pod's (PodVariables.tsx). */
export function VariableRows({ names, save, remove, hint, replaces }: VariableRowsProps) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      {names.length ? (
        <ul className={s.rows}>
          {names.map((key) => (
            <li key={key} className={s.row}>
              <span className={s.name} title={key}>
                {key}
              </span>
              <span className={s.value} aria-label="Hidden value">
                ••••••••
              </span>
              <button type="button" className={s.remove} aria-label={`Remove ${key}`} title="Remove" onClick={() => remove(key)}>
                <Icon name="trash" size={13} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {adding ? (
        <AddRow taken={names} save={save} hint={hint} replaces={replaces} close={() => setAdding(false)} />
      ) : (
        <button type="button" className={s.add} onClick={() => setAdding(true)}>
          <Icon name="plus" size={12} />
          Add a Variable
        </button>
      )}
    </>
  );
}

/** A name and its value, saved together. A pasted NAME=value fills both. */
function AddRow({ taken, save, hint, replaces, close }: { readonly taken: readonly string[]; readonly close: () => void } & Pick<VariableRowsProps, 'save' | 'hint' | 'replaces'>) {
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const valueInput = useRef<HTMLInputElement>(null);
  const name = key.trim();
  const problem = name ? envKeyProblem(name) : undefined;
  const submit = (): void => {
    if (!name || problem || !value || busy) return;
    setBusy(true);
    void save(name, value).then((ok) => {
      setBusy(false);
      if (ok) close();
    });
  };
  const pasted = (e: ClipboardEvent<HTMLInputElement>): void => {
    const [first] = parseEnvText(e.clipboardData.getData('text')).vars;
    if (!first?.value) return;
    e.preventDefault();
    setKey(first.key);
    setValue(first.value);
    valueInput.current?.focus();
  };
  const keys = (e: KeyboardEvent): void => {
    // Not a form of its own: the pod's rows are in a sheet, which is one.
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      submit();
    }
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  return (
    <div className={s.form} role="group" aria-label="New variable" onKeyDown={keys}>
      <div className={s.fields}>
        <input className={s.keyInput} value={key} onChange={(e) => setKey(e.target.value)} onPaste={pasted} placeholder="API_KEY" aria-label="Name" aria-invalid={Boolean(problem)} autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} />
        <input ref={valueInput} className={s.valueInput} type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Value" aria-label="Value" autoComplete="new-password" spellCheck={false} />
      </div>
      <div className={s.foot}>
        <span className={s.hint} role={problem ? 'alert' : undefined}>
          {problem ?? (taken.includes(name) ? replaces(name) : hint)}
        </span>
        <button type="button" className={s.quiet} onClick={close}>
          Cancel
        </button>
        <button type="button" className={s.save} disabled={!name || Boolean(problem) || !value || busy} onClick={submit}>
          Add
        </button>
      </div>
    </div>
  );
}

const count = (n: number): string => `${n} variable${n === 1 ? '' : 's'}`;
/** Their names, for a chip's tooltip. */
const listed = (keys: readonly string[]): string | undefined => keys.slice(0, 40).join(', ') || undefined;

/** Whose variables it may use beside its own: yours and the pod's, always, and those of the projects you let it. It belongs to none of them. */
function Projects({ item, names }: { readonly item: Sentinel; readonly names: SentinelEnvNames }) {
  const { act, update } = useSentinelActions();
  const all = useApp((st) => st.projects);
  const projects = all.filter((p) => p.root && !p.error);
  const home = projects.find((p) => p.id === item.projectId);
  const uses = item.uses ?? [];
  const refOf = (p: (typeof projects)[number]): StepProject => ({ name: p.name, ...(p.origin ? { origin: p.origin } : {}) });
  const has = (p: (typeof projects)[number]): boolean => p.id === home?.id || uses.some((u) => sameProject(u, refOf(p)));
  const toggle = (p: (typeof projects)[number]): void => {
    // The one its steps work in by themselves: they keep it by name, and it is a project like the others.
    if (p.id === home?.id) return void act(() => update(item.id, { projectId: null, steps: item.steps.map((st) => (st.in || !picksProject(st) ? st : { ...st, in: refOf(p) })) }));
    void act(() => update(item.id, { uses: has(p) ? uses.filter((u) => !sameProject(u, refOf(p))) : [...uses, refOf(p)] }));
  };
  const chip = (key: string, name: string, keys: readonly string[], id: string | undefined, off: (() => void) | undefined) => (
    <li key={key} className={s.chip} title={listed(keys)}>
      {id ? <ProjectIcon id={id} name={name} size={16} /> : <Icon name="person" size={13} />}
      <span>{name}</span>
      <small>{keys.length || 'none yet'}</small>
      {off ? (
        <button type="button" aria-label={`Stop using ${name}’s`} title={`Stop using ${name}’s`} onClick={off}>
          <Icon name="x" size={10} />
        </button>
      ) : null}
    </li>
  );
  // A friend wrote what it does: here it gets what it holds itself, and nothing of yours.
  if (item.friend) return <p className={s.line}>{`${item.friend.name} shares me with you. Here I use only my own variables, never yours, the pod’s or a project’s.`}</p>;
  return (
    <>
      <p className={s.line}>I belong to you, not to one project. I may use the environment variables of these:</p>
      <ul className={s.chips} aria-label="Whose variables I may use">
        {chip('yours', 'Yours', names.yours, undefined, undefined)}
        <li>
          <button type="button" className={s.pod} title={listed(names.pod ?? []) ?? 'Variables every whale gets'} onClick={() => openSheet({ kind: 'pod_env' })}>
            <Icon name="sentinel" size={13} />
            <span>The Pod’s</span>
            <small>{names.pod?.length || 'none yet'}</small>
          </button>
        </li>
        {home ? chip(home.id, home.name, names.project?.keys ?? [], home.id, () => toggle(home)) : null}
        {(names.uses ?? []).map((u) => {
          const p = projects.find((x) => sameProject(refOf(x), u));
          return chip(u.name, u.name, u.keys, p?.id, () => void act(() => update(item.id, { uses: uses.filter((x) => !sameProject(x, u)) })));
        })}
        <li>
          <PickMenu<string> label="Projects whose variables I may use" choices={projects.map((p) => ({ value: p.id, label: p.name, mark: <ProjectIcon id={p.id} name={p.name} size={16} /> }))} multiple chosen={projects.filter(has).map((p) => p.id)} onPick={(id) => toggle(projects.find((p) => p.id === id)!)}>
            <button type="button" className={s.pick}>
              <Icon name="plus" size={11} />
              A Project’s
            </button>
          </PickMenu>
        </li>
      </ul>
    </>
  );
}
