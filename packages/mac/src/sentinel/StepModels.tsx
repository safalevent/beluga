import { useMemo } from 'react';
import type { ClaudeStep, ModelChoice, Sentinel, Step } from '@beluga/core/sentinel/model.js';
import { MAX_FALLBACKS, choicesOf } from '@beluga/core/sentinel/fallback.js';
import { useAgentEntries, useRuntimesIn } from '../components/agent-options.js';
import { Select } from '../components/Select.js';
import { Button, IconButton } from '../components/ui.js';
import { useFactories } from '../factory/join/factories.js';
import { type StepModels, choiceFields, modelsHere, modelsOn } from './step-models.js';
import s from './sentinel.module.css';

/** The models this sentinel's steps can pick: your agents here, or the accounts and local models of the factory it's on. */
export function useStepModels(item: Sentinel): StepModels {
  const here = useAgentEntries({ project: item.projectId });
  const { runtimes, models } = useRuntimesIn({ project: item.projectId });
  const factories = useFactories();
  const factory = item.from && factories.find((f) => f.id === item.from!.factory);
  return useMemo(() => {
    if (!factory) return modelsHere(here);
    const used = item.steps.flatMap((st) => (st.kind === 'claude' ? choicesOf(st) : []));
    return modelsOn(factory, (agent) => (agent === 'claude' ? models : (runtimes.find((r) => r.id === agent)?.models ?? [])), item.from?.runsWith, used, item.team === true);
  }, [factory, here, runtimes, models, item.steps, item.from?.runsWith, item.team]);
}

/**
 * Who does an agent step, and who does it when that one can't (docs/sentinel.md, Models and
 * fallbacks): the first model, then its fallbacks in the order they're tried.
 */
export function StepModelFields({ step, item, change }: { step: ClaudeStep; item: Sentinel; change: (patch: Partial<ClaudeStep>) => void }) {
  const { entries, valueOf, choiceOf } = useStepModels(item);
  const fallbacks = step.fallbacks ?? [];
  const setFallbacks = (next: readonly ModelChoice[]): void => change({ fallbacks: next });
  // The first one it doesn't use yet.
  const free = (): ModelChoice => {
    const used = new Set(choicesOf(step).map(valueOf));
    const option = entries.flatMap((e) => ('options' in e ? e.options : [e])).find((o) => o.value && !o.disabled && !used.has(o.value));
    return option ? choiceOf(option.value) : {};
  };
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Model</span>
        <Select label="Agent and model" size="small" value={valueOf(step)} placeholder="Pick one" options={entries} onChange={(v) => change(choiceFields(choiceOf(v)))} />
      </div>
      {fallbacks.map((f, i) => (
        <div key={i} className={s.controlRow} data-fallback={i + 1}>
          <span className={s.controlLabel}>{i ? 'Then' : 'If it can’t run'}</span>
          <Select label={`Fallback ${i + 1}`} size="small" value={valueOf(f)} placeholder="Pick one" options={entries} onChange={(v) => setFallbacks(fallbacks.map((x, n) => (n === i ? choiceOf(v) : x)))} />
          {i ? <IconButton size="small" icon="chevronUp" label="Try it earlier" onClick={() => setFallbacks(fallbacks.map((x, n) => (n === i - 1 ? f : n === i ? fallbacks[i - 1]! : x)))} /> : null}
          <IconButton size="small" icon="x" label="Remove this fallback" onClick={() => setFallbacks(fallbacks.filter((_, n) => n !== i))} />
        </div>
      ))}
      {fallbacks.length < MAX_FALLBACKS ? (
        <div className={s.controlRow}>
          <span className={s.controlLabel}>{fallbacks.length ? '' : 'If it can’t run'}</span>
          <Button size="small" variant="quiet" icon="plus" onClick={() => setFallbacks([...fallbacks, free()])}>
            Add a Fallback
          </Button>
        </div>
      ) : null}
      {fallbacks.length ? <p className={s.hint}>The next one takes over when a model is down, signed out or at its limit. A bad answer is not tried again.</p> : null}
    </>
  );
}

/** Every agent step on one model; their own fallbacks stay. */
export const withModel = (steps: readonly Step[], choice: ModelChoice): Step[] => steps.map((st) => (st.kind === 'claude' ? { ...st, ...choiceFields(choice) } : st));
