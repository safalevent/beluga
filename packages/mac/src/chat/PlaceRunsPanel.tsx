import { useState } from 'react';
import { type PlaceRun, copyNow, placeRunWords } from '@beluga/shared/place-runs.js';
import { Button, Dot, Tip } from '../components/ui.js';
import { Panel } from '../layout/inspector-parts.js';
import { useApi, useApp } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { useClock } from '../lib/window-active.js';
import s from './chat-schedules.module.css';

/**
 * What a chat ran on its other places (run_on_place), in its Info panel: the newest command on each,
 * how it went, and the copy still there, which Delete removes. Only when the chat ran something.
 */

const MINUTE_MS = 60_000;
const TONE = { running: 'claude', passed: 'ok', failed: 'warn', 'timed-out': 'warn', 'no-answer': 'muted' } as const;

export function PlaceRunsPanel({ workspaceId }: { readonly workspaceId: string }) {
  const runs = useApp((st) => (st.placeRuns ?? []).filter((r) => r.workspaceId === workspaceId || r.source === workspaceId), sameDeep);
  const now = useClock(runs.some((r) => r.copy?.until !== undefined), MINUTE_MS);
  if (!runs.length) return null;
  return (
    <Panel title="Ran elsewhere">
      <div className={s.list} role="list" aria-label="Ran elsewhere">
        {[...runs].sort((a, b) => b.at - a.at).map((r) => (
          <RunRow key={r.id} run={r} now={now} />
        ))}
      </div>
    </Panel>
  );
}

function RunRow({ run, now }: { readonly run: PlaceRun; readonly now: number }) {
  const api = useApi();
  const [going, setGoing] = useState(false);
  const [trouble, setTrouble] = useState<string>();
  const remove = (): void => {
    setGoing(true);
    setTrouble(undefined);
    api.machines['runs.remove'](run.id)
      .catch((err: unknown) => setTrouble(err instanceof Error ? err.message : String(err)))
      .finally(() => setGoing(false));
  };
  return (
    <div className={s.row} role="listitem" data-place-run={run.state}>
      <span className={s.dot}>
        <Dot tone={TONE[run.state]} live={run.state === 'running'} />
      </span>
      <span className={s.text} style={{ flex: 1 }}>
        <span className={s.name} title={run.command}>
          {run.place}: {run.command}
        </span>
        <span className={s.when} title={trouble}>
          {trouble ?? placeRunWords(run, now)}
        </span>
      </span>
      {run.state !== 'running' && copyNow(run, now) ? (
        <Tip label={`Delete the copy on ${run.place}`}>
          <Button size="small" variant="quiet" icon="trash" aria-label={`Delete the copy on ${run.place}`} disabled={going} onClick={remove} />
        </Tip>
      ) : null}
    </div>
  );
}
