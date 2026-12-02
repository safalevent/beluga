import type { NamedUsageWindow, Usage } from '../../../protocol.js';
import type { PlanUsage } from '../../usage.js';

/** Utilization may come as a 0–1 fraction or a 0–100 percentage depending on the source. */
export function toPct(value: number | null | undefined): number | undefined {
  if (value === null || value === undefined || !Number.isFinite(value)) return undefined;
  const pct = value <= 1 ? value * 100 : value;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/** A value already in percent (0–100), never a fraction: 1 is 1%, not 100%. */
export function fromPercent(value: number | null | undefined): number | undefined {
  if (value === null || value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** Seconds, milliseconds or ISO strings → epoch ms. */
export function toMs(value: number | string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isNaN(t) ? undefined : t;
  }
  return value < 1e12 ? value * 1000 : value;
}

interface RateLimitInfo {
  readonly rateLimitType?: string;
  readonly utilization?: number;
  readonly resetsAt?: number;
}

/** Map a streamed rate_limit_event into a partial usage update. */
export function fromRateLimitEvent(info: RateLimitInfo): Partial<Usage> | undefined {
  const pct = toPct(info.utilization);
  if (pct === undefined) return undefined;
  const window = { pct, resetsAt: toMs(info.resetsAt) };
  if (info.rateLimitType === 'five_hour') return { fiveHour: window };
  if (info.rateLimitType === 'seven_day') return { week: window };
  return undefined;
}

interface UsageWindowResponse {
  readonly utilization: number | null;
  readonly resets_at: string | null;
}

/** A weekly window of one model, labeled by the server ('Fable'). */
interface ModelWindowResponse extends UsageWindowResponse {
  readonly display_name: string;
}

interface UsageResponse {
  readonly subscription_type: string | null;
  readonly rate_limits_available: boolean;
  readonly rate_limits: {
    five_hour?: UsageWindowResponse | null;
    seven_day?: UsageWindowResponse | null;
    seven_day_opus?: UsageWindowResponse | null;
    seven_day_sonnet?: UsageWindowResponse | null;
    model_scoped?: readonly ModelWindowResponse[] | null;
  } | null;
}

/** As many windows as a provider's usage carries (protocol.ts), and as long a label. */
const MAX_WINDOWS = 6;
const MAX_LABEL = 32;

/** "Fable weekly": a model's own weekly window, next to "Weekly" (all models). */
const modelLabel = (model: string): string => `${model.trim().slice(0, MAX_LABEL - ' weekly'.length).trim()} weekly`;

/**
 * Claude's weekly window per model, from the /usage response: the server's own list (`model_scoped`),
 * then the older fixed pair (Opus, Sonnet) where the list doesn't have that model. Undefined when the
 * response says nothing about them (no list: an answer from cached data), so what's known is kept;
 * an empty list means the plan has none.
 */
function modelWindows(limits: NonNullable<UsageResponse['rate_limits']>): NamedUsageWindow[] | undefined {
  if (!Array.isArray(limits.model_scoped)) return undefined;
  const rows: ModelWindowResponse[] = [
    ...limits.model_scoped,
    ...(limits.seven_day_opus ? [{ ...limits.seven_day_opus, display_name: 'Opus' }] : []),
    ...(limits.seven_day_sonnet ? [{ ...limits.seven_day_sonnet, display_name: 'Sonnet' }] : []),
  ];
  const out = new Map<string, NamedUsageWindow>();
  for (const row of rows) {
    const pct = fromPercent(row?.utilization);
    if (pct === undefined || typeof row.display_name !== 'string' || !row.display_name.trim()) continue;
    const label = modelLabel(row.display_name);
    const key = label.toLowerCase();
    if (out.has(key) || out.size >= MAX_WINDOWS) continue;
    const resetsAt = toMs(row.resets_at);
    out.set(key, { label, pct, ...(resetsAt ? { resetsAt } : {}) });
  }
  return [...out.values()];
}

/** Map the (experimental) /usage response into our Usage shape. Its utilization is a percentage (0–100, per the SDK's types). */
export function fromUsageResponse(res: UsageResponse, now = Date.now()): PlanUsage | undefined {
  if (!res.rate_limits_available || !res.rate_limits) return undefined;
  const win = (w: UsageWindowResponse | null | undefined) => {
    const pct = fromPercent(w?.utilization);
    return pct === undefined ? undefined : { pct, resetsAt: toMs(w?.resets_at) };
  };
  const windows = modelWindows(res.rate_limits);
  return {
    plan: res.subscription_type ?? undefined,
    fiveHour: win(res.rate_limits.five_hour),
    week: win(res.rate_limits.seven_day),
    ...(windows ? { windows } : {}),
    updatedAt: now,
  };
}

/** "42% · resets 3:10 PM" style summary. */
export function describeWindow(w: { pct: number; resetsAt?: number } | undefined): string {
  if (!w) return '–';
  const reset = w.resetsAt ? ` · resets ${new Date(w.resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
  return `${w.pct}%${reset}`;
}
