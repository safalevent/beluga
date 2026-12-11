import { LIMIT_UNKNOWN_MS } from '../../../shared/auto-continue.js';
import { STAND_IN_MODEL, isFable, standInLine } from '../../../shared/fable-limit.js';
import type { PlanUsage } from '../../usage.js';

/**
 * The window Claude Code names when Fable's own weekly limit refuses a request (its "Fable limit";
 * the limits for every model are `five_hour` and `seven_day`). Claude Code's own `fallbackModel`
 * never switches at a usage limit, only when a model is overloaded or unavailable.
 */
const FABLE_WINDOW = 'seven_day_overage_included';

/**
 * What's known of Fable's own limit on one sign-in, from its runs (shared/fable-limit.ts). Kept in
 * memory: after a restart, Fable's next refusal says it again.
 */
export class FableLimit {
  private until = 0;
  /** When the limit said it resets (unset: it didn't say, and Fable is tried again after LIMIT_UNKNOWN_MS). */
  private resetsAt: number | undefined;
  /** This account can't use Opus: not tried again until then, the end of the limit it was tried at. */
  private noOpusUntil = 0;
  /** A run that picked no model was on Fable: it's Claude Code's default here. */
  private byDefault = false;
  /** The chats told about this limit (its `until`), so each hears it once. */
  private readonly told = new Map<string, number>();

  constructor(private readonly on: () => boolean) {}

  /** The model a run that picked `picked` (unset: Claude Code's default) uses now. */
  modelFor(picked: string | undefined): string | undefined {
    return this.on() && Date.now() < this.until && this.until !== this.noOpusUntil && (picked ? isFable(picked) : this.byDefault) ? STAND_IN_MODEL : picked;
  }

  /** Whether a refusal is Fable's own, and Opus may go on: `model` is what ran, `window` what refused it. */
  standsIn(model: string | undefined, window: string | undefined): boolean {
    return this.on() && Date.now() >= this.noOpusUntil && isFable(model) && window === FABLE_WINDOW;
  }

  reached(picked: string | undefined, resetsAt: number | undefined): void {
    const now = Date.now();
    this.resetsAt = resetsAt && resetsAt > now ? resetsAt : undefined;
    this.until = this.resetsAt ?? now + LIMIT_UNKNOWN_MS;
    if (!picked) this.byDefault = true;
  }

  /** Opus isn't there for this account: this limit waits, as with the setting off. When it resets (0: it didn't say). */
  withoutOpus(): number {
    this.noOpusUntil = this.until;
    return this.resetsAt ?? 0;
  }

  /** Until when Opus answers. */
  get standInUntil(): number {
    return this.until;
  }

  /** What to say in `channel`, once for each limit. */
  line(channel = ''): string | undefined {
    if (this.told.get(channel) === this.until) return undefined;
    this.told.set(channel, this.until);
    return standInLine(this.resetsAt);
  }

  /** Fresh plan usage: with room in Fable's window again (an early reset, a bigger plan), Fable is used again. */
  usage(usage: PlanUsage | undefined): void {
    if (usage?.windows?.some((w) => isFable(w.label) && w.pct < 100)) this.until = 0;
  }
}
