import { lastRunOf } from '@beluga/core/sentinel/model.js';
import type { SentinelState } from '@beluga/core/sentinel/model.js';
import { type Dashboard, dashboardSentinels } from '@beluga/core/sentinel/dashboard-model.js';
import { ago } from '../tasks/tasks-model.js';
import n from './numbers.module.css';

/** How fresh a dashboard is. Who fills it is in its widgets, in person. */
export function FedBy({ d, state, now }: { d: Dashboard; state: SentinelState; now: number }) {
  const newest = Math.max(0, ...dashboardSentinels(d).map((id) => lastRunOf(state, id)?.endedAt ?? 0));
  return newest ? <span className={n.fresh}>Updated {ago(newest, now)}</span> : null;
}
