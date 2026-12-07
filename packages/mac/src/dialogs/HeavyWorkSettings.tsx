import { useEffect, useMemo, useState } from 'react';
import { HEAVY_RUNS_MAX, HEAVY_WORKERS_MAX, HEAVY_WORK_DEFAULT, type HeavyMode, type HeavyStatus, type HeavyWork, heavyBudgetLine } from '@beluga/shared/heavy-work.js';
import { Segmented } from '../components/ui.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { oneAtATime } from '../lib/one-at-a-time.js';
import { computerWord, takeTurnsLabel, thisComputer } from '../lib/os-words.js';
import { everyWhileShown } from '../lib/window-active.js';
import { Group, Row } from './settings-controls.js';
import s from './settings.module.css';

const MODES: ReadonlyArray<{ value: HeavyMode; label: string; hint: string }> = [
  { value: 'gentle', label: 'Gentle', hint: `Fewer at once, fewer workers: the ${computerWord()} stays quick for you` },
  { value: 'auto', label: 'Auto', hint: `Sized to ${thisComputer()}’s memory and cores` },
  { value: 'fast', label: 'Fast', hint: `More at once: done sooner, the ${computerWord()} works harder` },
  { value: 'custom', label: 'Custom', hint: 'Your own numbers' },
  { value: 'off', label: 'Off', hint: 'No turns: every agent runs its tests at once' },
];

/** "2 running now: beluga: npm test; ratel: pnpm build · 44% memory free". */
function nowLine(status: HeavyStatus | undefined): string | undefined {
  if (!status) return undefined;
  const free = status.freeMemory !== undefined ? ` · ${status.freeMemory}% memory free` : '';
  if (!status.running.length) return `Nothing heavy running now${free}.`;
  return `${status.running.length} running now: ${status.running.map((r) => r.label).join('; ')}${free}.`;
}

/** A slider saved when you let go. */
function Slider({ label, value, max, onCommit }: { label: string; value: number; max: number; onCommit: (n: number) => void }) {
  const [n, setN] = useState(value);
  useEffect(() => setN(value), [value]);
  const commit = (): void => {
    if (n !== value) onCommit(n);
  };
  return (
    <span className={s.sliderEnds}>
      <span>Fewer</span>
      <input className={s.slider} type="range" aria-label={label} min={1} max={max} step={1} value={n} onChange={(e) => setN(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <span>More</span>
    </span>
  );
}

/**
 * Settings › Claude › Working at once › Tests and builds (BLG-1212): how your agents' heavy commands
 * take turns on this computer. A preset, or your own numbers; what this computer gets and what runs now.
 */
export function HeavyWorkSettings() {
  const api = useApi();
  const { client } = useBeluga();
  const pref: HeavyWork = useApp((st) => st.prefs.heavyWork) ?? HEAVY_WORK_DEFAULT;
  const [status, setStatus] = useState<HeavyStatus | undefined>();
  const refresh = useMemo(() => oneAtATime(() => client.call('session.heavyWork').then((v) => setStatus(v as HeavyStatus), () => undefined)), [client]);
  useEffect(() => {
    refresh();
    return everyWhileShown(refresh, 5_000);
  }, [refresh, pref.mode, pref.runs, pref.workers]);
  const save = (patch: Partial<HeavyWork>): void => void api.session.setPrefs({ heavyWork: { ...pref, ...patch } });
  const cores = status?.size.cores ?? HEAVY_WORKERS_MAX;
  return (
    <Group title="Tests and builds">
      <Row label={takeTurnsLabel()} detail={status ? heavyBudgetLine(status) : `Tests, builds and type checks your agents start wait for a free turn, so the ${computerWord()} never runs out of memory.`}>
        <Segmented label="Tests and builds" radio size="small" value={pref.mode} options={MODES} onChange={(mode) => save(mode === 'custom' && status?.budget ? { mode, runs: status.budget.runs, workers: status.budget.workers } : { mode })} />
      </Row>
      {pref.mode === 'custom' ? (
        <>
          <Row label="At once" detail={`Up to ${pref.runs} test or build runs at the same time. Past that, one waits for a turn.`}>
            <Slider label="Runs at once" value={pref.runs} max={HEAVY_RUNS_MAX} onCommit={(runs) => save({ runs })} />
          </Row>
          <Row label="Workers each" detail={`Each run uses up to ${Math.min(pref.workers, cores)} workers (test files in parallel, build jobs).`}>
            <Slider label="Workers each" value={Math.min(pref.workers, cores)} max={Math.max(1, Math.min(cores, HEAVY_WORKERS_MAX))} onCommit={(workers) => save({ workers })} />
          </Row>
        </>
      ) : null}
      {pref.mode !== 'off' ? <Row label="Now" detail={nowLine(status) ?? '…'} /> : null}
    </Group>
  );
}
