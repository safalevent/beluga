import type { Glance } from './glance.js';
import { RUNS_SHOWN } from './glance.js';
import s from './glance.module.css';

/** The same thing under two names is said once. */
const same = (a: string, b: string | undefined): boolean => b !== undefined && a.trim().toLowerCase() === b.trim().toLowerCase();

/** A sentinel's picture (glance.ts), in its own colours. `big`: all of it on one line; else the value, over its Floor. `said`: what is written over it already. */
export function AtAGlance({ of: g, big, said, onRun }: { of: Glance; big?: boolean; said?: string; onRun?: (id: string) => void }) {
  if (!big && (g.kind === 'number' || g.kind === 'bars'))
    return (
      <span className={s.value}>
        {same(g.label, said) ? null : <span className={s.label}>{g.label}</span>}
        <span>
          <strong>{g.value}</strong>
          {g.kind === 'number' && g.change ? <b data-tone={g.tone}>{g.change}</b> : null}
        </span>
      </span>
    );
  if (g.kind === 'number')
    return (
      <div className={s.number} data-big>
        <span className={s.label}>{g.label}</span>
        <strong>{g.value}</strong>
        {g.change ? <b data-tone={g.tone}>{g.change}</b> : null}
        {g.points.length > 2 ? <Trend points={g.points} /> : null}
      </div>
    );
  if (g.kind === 'bars') {
    const most = Math.max(1, ...g.bars.map((b) => b.value));
    return (
      <div className={s.number} data-big>
        <span className={s.label}>{g.label}</span>
        <strong>{g.value}</strong>
        <span className={s.bars} aria-hidden="true">
          {g.bars.map((b) => (
            <i key={b.key} data-none={b.value ? undefined : ''} style={{ height: `${Math.max(8, (b.value / most) * 100)}%` }} />
          ))}
        </span>
      </div>
    );
  }
  if (g.kind === 'steps')
    return (
      <ol className={s.steps}>
        {g.steps.map((x) => (
          <li key={x.id} data-state={x.state}>
            <i aria-hidden="true" />
            {x.state === 'now' ? `${x.name}…` : x.name}
          </li>
        ))}
      </ol>
    );
  const failed = g.runs.length - 1 - g.runs.findLastIndex((r) => r.tone !== 'error');
  return (
    <div className={s.runs} data-big={big || undefined} role="group" aria-label="Its last runs">
      {/* Room for the ones to come, so a new one doesn't start in the middle of nowhere. */}
      {Array.from({ length: big ? 0 : Math.max(0, RUNS_SHOWN - g.runs.length) }, (_, i) => (
        <i key={i} aria-hidden="true" />
      ))}
      {g.runs.map((r) => (
        <button key={r.id} type="button" tabIndex={-1} data-tone={r.tone} aria-label={r.label} title={r.label} onClick={(e) => (e.stopPropagation(), onRun?.(r.id))} />
      ))}
      {big && failed > 1 ? <span className={s.streak}>Failed {failed} times in a row</span> : null}
    </div>
  );
}

/** Where its number came from, from edge to edge: what a widget stands on. */
export function Floor({ of: g }: { of: Extract<Glance, { kind: 'number' | 'bars' }> }) {
  if (g.kind === 'number') return <span className={s.floor}>{g.points.length > 2 ? <Trend points={g.points} /> : null}</span>;
  const most = Math.max(1, ...g.bars.map((b) => b.value));
  return (
    <span className={s.floor} data-bars="" aria-hidden="true">
      {g.bars.map((b) => (
        <i key={b.key} data-none={b.value ? undefined : ''} style={{ height: `${Math.max(7, (b.value / most) * 100)}%` }} />
      ))}
    </span>
  );
}

const W = 160;
const H = 44;

/** Where it came from, as one soft line up to a dot at now. */
function Trend({ points }: { points: readonly number[] }) {
  const low = Math.min(...points);
  const span = Math.max(...points) - low || 1;
  const at = points.map((y, i) => [(i / (points.length - 1)) * W, H - 6 - ((y - low) / span) * (H - 14)] as const);
  const line = at.reduce((d, [x, y], i) => {
    if (!i) return `M${x.toFixed(1)},${y.toFixed(1)}`;
    const [px, py] = at[i - 1]!;
    const mid = ((px + x) / 2).toFixed(1);
    return `${d}C${mid},${py.toFixed(1)} ${mid},${y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
  }, '');
  const [, y] = at.at(-1)!;
  return (
    <span className={s.trend} aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <path d={`${line}V${H}H0Z`} />
        <path d={line} vectorEffect="non-scaling-stroke" />
      </svg>
      <i style={{ top: `${(y / H) * 100}%` }} />
    </span>
  );
}
