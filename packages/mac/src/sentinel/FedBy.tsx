import { RUN_STATE_INFO, lastRunOf } from '@beluga/core/sentinel/model.js';
import type { SentinelState } from '@beluga/core/sentinel/model.js';
import { type Dashboard, dashboardSentinels } from '@beluga/core/sentinel/dashboard-model.js';
import { Icon } from '../components/Icon.js';
import { Tip } from '../components/ui.js';
import { ago } from '../tasks/tasks-model.js';
import { brokenWords, iconOf, nextText } from './sentinel-model.js';
import { useSentinelActions } from './use-sentinel.js';
import n from './numbers.module.css';

/** As many as have room beside the name; the rest are a number. */
const SHOWN = 8;

/** Who fills a dashboard: its sentinels as small marks beside its name (one that stopped or failed says so), each a click away; and how fresh it is. */
export function FedBy({ d, state, now }: { d: Dashboard; state: SentinelState; now: number }) {
  const a = useSentinelActions();
  const feeds = dashboardSentinels(d).flatMap((id) => state.items.find((i) => i.id === id) ?? []);
  if (!feeds.length) return null;
  const lasts = feeds.map((f) => ({ f, last: lastRunOf(state, f.id) }));
  const newest = Math.max(0, ...lasts.map(({ last }) => last?.endedAt ?? 0));
  return (
    <span className={n.fedBy}>
      <span className={n.feeds} role="group" aria-label="Filled by">
        {lasts.slice(0, SHOWN).map(({ f, last }) => {
          const next = state.nextAt[f.id];
          const bad = brokenWords(f) !== undefined || last?.state === 'failed';
          const how = brokenWords(f) ?? [last ? `${RUN_STATE_INFO[last.state].label} ${ago(last.startedAt, now)}` : 'No runs yet', f.paused ? 'paused' : next !== undefined ? `next ${nextText(next, now)}` : undefined].filter(Boolean).join(' · ');
          return (
            <Tip key={f.id} label={`${f.name} · ${how}`}>
              <button type="button" className={n.feed} data-paused={f.paused || undefined} data-bad={bad || undefined} aria-label={`${f.name}, ${how}`} onClick={() => a.open(f.id)}>
                <Icon name={iconOf(f.icon)} size={12} />
              </button>
            </Tip>
          );
        })}
        {lasts.length > SHOWN ? <span className={n.feedMore}>+{lasts.length - SHOWN}</span> : null}
      </span>
      {newest ? <span className={n.fresh}>Updated {ago(newest, now)}</span> : null}
    </span>
  );
}
