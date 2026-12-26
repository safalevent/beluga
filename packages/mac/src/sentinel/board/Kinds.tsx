import { type ReactNode, useMemo } from 'react';
import { type Tile, metricOf, tileDays, tileMetrics, tileParts } from '@beluga/core/sentinel/dashboard-model.js';
import { formatMetric } from '@beluga/core/sentinel/metrics.js';
import { type Sentinel, type SentinelState, awayWords, firstLine, lastRunOf } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { CREATURE_TINTS, type CreatureTint } from '@beluga/shared/creature.js';
import { useDark } from '../../lib/use-dark.js';
import { useClock } from '../../lib/window-active.js';
import { ago } from '../../tasks/tasks-model.js';
import { Answers } from '../bot/BotMessage.js';
import { CreatureFace, coatStyle, swatchOf } from '../bot/Creature.js';
import { Swell } from '../bot/Swell.js';
import { splitSaid } from '../bot/glance.js';
import { useLastSaid, useMood } from '../bot/use-mood.js';
import { headlineOf, nextText } from '../sentinel-model.js';
import { tileCaption } from '../numbers-model.js';
import { useSentinelActions } from '../use-sentinel.js';
import type { Room } from './NumberWidget.js';
import { Filler, Speaks, Tank, useBox } from './Sea.js';
import s from './kinds.module.css';
import sea from './sea.module.css';
import w from './widgets.module.css';

/**
 * The tiles that are pictures (docs/sentinel.md §10): a goal's ring, shares, a ranking, a calendar,
 * how the runs went, a sentinel speaking, what comes next. Each reads at a glance, in the colours of
 * its board or of who fills it (--coat, --coat-line).
 */
interface KindProps {
  readonly tile: Tile;
  readonly state: SentinelState;
}
/** A picture with its name over it. */
const Named = ({ tile, state, titleInput, children }: KindProps & { titleInput?: ReactNode; children: ReactNode }) => (
  <div className={`${w.number} ${s.named}`}>
    <div className={w.words}>
      <span className={w.label}>{titleInput ?? <span>{tileCaption(state, tile).title}</span>}</span>
    </div>
    {children}
  </div>
);
const Nothing = ({ children }: { children: string }) => <p className={s.nothing}>{children}</p>;

/** A number on its way: its tank fills up, and past the goal the whale is glad. */
export function Goal({ tile, state, room, item, titleInput }: KindProps & { room: Room; item: Sentinel | undefined; titleInput?: ReactNode }) {
  const m = metricOf(state, tile.metric);
  const now = m?.points.at(-1)?.value;
  const title = <span className={w.label}>{titleInput ?? <span>{tileCaption(state, tile).title}</span>}</span>;
  if (!m || now === undefined || !tile.goal)
    return (
      <div className={w.goal}>
        <div className={w.words}>{title}</div>
        <Nothing>Waiting for its first number</Nothing>
      </div>
    );
  const share = now / tile.goal;
  const left = tile.goal - now;
  const percent = `${Math.round(share * 100)}%`;
  return (
    <div className={w.goal} data-room={room}>
      <Tank share={share} item={item} whale={room === 'large' ? 92 : room === 'wide' ? 66 : 48} {...(room === 'small' ? {} : { goal: formatMetric(tile.goal, m.unit) })} />
      <div className={w.words}>
        {title}
        <strong className={w.value} data-value="" style={{ '--chars': 7 } as React.CSSProperties}>
          {room === 'small' ? percent : formatMetric(now, m.unit)}
        </strong>
        <span className={w.change}>
          {room === 'small' ? null : <b>{percent}</b>}
          {left > 0 ? `${formatMetric(left, m.unit)} to go` : 'You are there'}
        </span>
      </div>
    </div>
  );
}

/** Parts past this are one, the rest. */
const SLICES = 6;
/** Each part in a creature's colour, the board's own first. */
function useSlices(first: CreatureTint | undefined): (i: number) => { readonly body: string; readonly line: string } {
  const dark = useDark();
  return useMemo(() => {
    // An order that keeps neighbours apart: warm beside cool, light beside dark.
    const order: readonly CreatureTint[] = CREATURE_TINTS.filter((_, i) => i % 2 === 0).concat(CREATURE_TINTS.filter((_, i) => i % 2 === 1));
    const tints = first ? [first, ...order.filter((t) => t !== first)] : order;
    return (i) => {
      const c = swatchOf(tints[i % tints.length]!, dark) as { background: string; borderColor: string };
      return { body: c.background, line: c.borderColor };
    };
  }, [first, dark]);
}

const R = 38;
/** What makes up the whole: a ring, and each part named beside it. */
export function Share({ tile, state, tint, item, titleInput }: KindProps & { tint: CreatureTint | undefined; item: Sentinel | undefined; titleInput?: ReactNode }) {
  const parts = tileParts(state, tile);
  const colour = useSlices(tint);
  const all = parts.reduce((n, p) => n + p.value, 0);
  if (!parts.length || all <= 0) return <Nothing>Nothing to share out yet</Nothing>;
  const unit = tileMetrics(state, tile)[0]?.unit ?? 'plain';
  const rest = parts.slice(SLICES - 1);
  const slices = parts.length > SLICES ? [...parts.slice(0, SLICES - 1), { label: `${rest.length} more`, value: rest.reduce((n, p) => n + p.value, 0) }] : parts;
  let from = 0;
  return (
    <Named tile={tile} state={state} titleInput={titleInput}>
      <div className={s.share}>
      <span className={s.pie}>
        <svg viewBox="0 0 100 100" aria-hidden="true">
          {slices.map((p, i) => {
            const size = (p.value / all) * 100;
            const at = from;
            from += size;
            // A hair of the card between two.
            return <circle key={p.label} cx="50" cy="50" r={R} pathLength={100} stroke={colour(i).body} strokeDasharray={`${Math.max(0.6, size - (slices.length > 1 ? 1.2 : 0))} 100`} strokeDashoffset={-at} />;
          })}
        </svg>
        <span>
          {item ? <Filler item={item} size={54} /> : null}
          <strong>{formatMetric(all, unit)}</strong>
        </span>
      </span>
      <ul>
        {slices.map((p, i) => (
          <li key={p.label} title={formatMetric(p.value, unit)}>
            <i style={{ background: colour(i).body }} />
            <span>{p.label}</span>
            <b>{Math.round((p.value / all) * 100)}%</b>
          </li>
        ))}
      </ul>
    </div>
    </Named>
  );
}

/** The largest first, each as long as it is large. */
export function Rank({ tile, state, item, titleInput }: KindProps & { item: Sentinel | undefined; titleInput?: ReactNode }) {
  const parts = tileParts(state, tile);
  if (!parts.length) return <Nothing>Nothing to rank yet</Nothing>;
  const unit = tileMetrics(state, tile)[0]?.unit ?? 'plain';
  const most = Math.max(...parts.map((p) => Math.abs(p.value))) || 1;
  return (
    <Named tile={tile} state={state} titleInput={titleInput}>
      <ol className={s.rank}>
      {parts.slice(0, tile.height === 2 ? 6 : 2).map((p, i) => (
        <li key={p.label}>
          <span>
            <i style={{ width: `${Math.max(3, (Math.abs(p.value) / most) * 100)}%` }} aria-hidden="true" />
            <em>{p.label}</em>
            {!i && item ? (
              <span className={s.leads}>
                <Filler item={item} size={44} />
              </span>
            ) : null}
          </span>
          <b>{formatMetric(p.value, unit)}</b>
        </li>
      ))}
    </ol>
    </Named>
  );
}

const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', ''];
/** A calendar, a square a day: the stronger the colour, the higher the number. */
export function Days({ tile, state, item, titleInput }: KindProps & { item: Sentinel | undefined; titleInput?: ReactNode }) {
  const now = useClock(true, 300_000);
  const weeks = tile.width >= 6 ? 26 : tile.width >= 3 ? 14 : 9;
  const days = tileDays(state, tile, now, weeks);
  const m = metricOf(state, tile.metric);
  const values = days.flatMap((d) => (d.value === undefined ? [] : [d.value]));
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  return (
    <Named tile={tile} state={state} titleInput={titleInput}>
      <div className={s.days} style={{ '--weeks': weeks } as React.CSSProperties}>
      <span className={s.weekdays} aria-hidden="true">
        {WEEKDAYS.map((d, i) => (
          <i key={i}>{d}</i>
        ))}
      </span>
      <div role="img" aria-label={`${values.length} days with something in the last ${weeks} weeks`}>
        {days.map((d) => (
          <i
            key={d.at}
            data-ahead={d.at > now ? '' : undefined}
            data-bad={d.bad ? '' : undefined}
            style={d.value === undefined ? undefined : ({ '--much': `${Math.round(28 + ((d.value - low) / span) * 72)}%` } as React.CSSProperties)}
            data-some={d.value === undefined ? undefined : ''}
            title={`${new Date(d.at).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}${d.value === undefined ? '' : `: ${m ? formatMetric(d.value, m.unit) : `${d.value} ${d.value === 1 ? 'run' : 'runs'}`}`}`}
          />
        ))}
      </div>
      {item ? (
        <span className={s.keeper}>
          <Filler item={item} size={46} />
        </span>
      ) : null}
    </div>
    </Named>
  );
}

/** How its last runs went, the newest last. */
const RUNS = 14;
const wentOf = (state: SentinelState, x: Sentinel) => state.runs.filter((r) => r.sentinelId === x.id && r.endedAt !== undefined && (r.state === 'done' || r.state === 'failed')).slice(-RUNS);

/** What is wrong with one, in a few words; none: it is fine. */
const wrongWith = (state: SentinelState, x: Sentinel): string | undefined => {
  if (x.away) return awayWords(x.away);
  if (x.pausedWhy) return x.pausedWhy;
  if (state.troubles?.[x.id]) return state.troubles[x.id];
  const last = lastRunOf(state, x.id);
  return !x.paused && last?.state === 'failed' ? headlineOf(last) : undefined;
};
const Runs = ({ of }: { of: ReturnType<typeof wentOf> }) => (
  <span className={s.runs} aria-label={`${of.filter((r) => r.state === 'done').length} of the last ${of.length} runs went well`} role="img">
    {of.map((r) => (
      <i key={r.id} data-bad={r.state === 'failed' ? '' : undefined} />
    ))}
  </span>
);

/** How its last runs went, as bubbles that rise from it: the newest nearest and largest, one that failed in red. */
const BUBBLES = 6;
function Bubbles({ of, name, open }: { of: ReturnType<typeof wentOf>; name: string; open: (runId: string) => void }) {
  return (
    <span className={s.bubbles}>
      {of
        .slice(-BUBBLES)
        .map((r, i, all) => (
          <button key={r.id} type="button" data-grab="" data-bad={r.state === 'failed' ? '' : undefined} style={{ '--age': all.length - 1 - i } as React.CSSProperties} title={`${name}, ${ago(r.endedAt!)}: ${headlineOf(r)}`} aria-label={`${name}, ${ago(r.endedAt!)}: ${headlineOf(r)}`} onClick={() => open(r.id)} />
        ))}
    </span>
  );
}

/** Whether all is well: a sentence, who needs a look and why, and everybody else in the water. With one of them: how its runs went. */
export function Status({ tile, state, titleInput }: KindProps & { titleInput?: ReactNode }) {
  const a = useSentinelActions();
  const dark = useDark();
  const { ref, width } = useBox();
  const one = tile.sentinelId ? state.items.find((x) => x.id === tile.sentinelId) : undefined;
  const all = one ? [one] : state.items.filter((x) => wentOf(state, x).length || wrongWith(state, x));
  const title = <span className={w.label}>{titleInput ?? <span>{tileCaption(state, tile).title}</span>}</span>;
  const bad = all.flatMap((x) => { const why = wrongWith(state, x); return why ? [{ x, why }] : []; });
  const went = one ? wentOf(state, one) : [];
  const good = went.filter((r) => r.state === 'done').length;
  const says = one ? (went.length ? `${good} of ${went.length} went well` : 'Not run yet') : !all.length ? 'Nobody has run yet' : !bad.length ? 'All is well' : bad.length === 1 ? 'One needs a look' : `${bad.length} need a look`;
  // As many as stand beside each other without hiding a face, the ones with something wrong first.
  const swim = [...bad.map((b) => b.x), ...all.filter((x) => !bad.some((b) => b.x.id === x.id))].slice(0, Math.max(1, Math.floor((width - 20) / 60)));
  const size = one ? 84 : Math.round(Math.max(52, Math.min(76, (width - 20) / swim.length - 6)));
  return (
    <div ref={ref} className={`${w.number} ${s.status}`} data-room={tile.height === 2 ? 'wide' : undefined} style={one ? undefined : coatStyle('lagoon', dark)}>
      <div className={w.words}>
        {title}
        <strong className={w.value} style={{ '--chars': says.length * 0.86 } as React.CSSProperties}>
          {says}
        </strong>
        {one && went.length ? <Runs of={went} /> : null}
      </div>
      {bad.length && tile.height === 2 ? (
        <ul className={s.bad}>
          {bad.slice(0, 2).map(({ x, why }) => (
            <li key={x.id}>
              <button type="button" onClick={() => a.open(x.id)}>
                <b>{x.name}</b>
                <span>{why}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className={`${sea.pod} ${s.pod}`}>
        <Swell wave="back" className={sea.waveBack!} />
        <span>
          {swim.map((x) => (
            <span key={x.id} className={s.swims} style={coatStyle(botOf(x).tint, dark)}>
              {!one && tile.height === 2 ? <Bubbles of={wentOf(state, x)} name={x.name} open={a.openRun} /> : null}
              <Filler item={x} size={size} />
            </span>
          ))}
        </span>
        <Swell wave="front" className={sea.waveFront!} />
        <i />
      </div>
    </div>
  );
}

/** A sentinel, here in person, in its water: what it said last, or what it asks, with the answers. */
export function Says({ item, state, tall }: { item: Sentinel; state: SentinelState; tall: boolean }) {
  const me = botOf(item);
  const mood = useMood(item);
  const said = useLastSaid(item.id);
  const last = lastRunOf(state, item.id);
  const ask = state.chats?.chats.find((c) => c.sentinelId === item.id)?.ask;
  const words = ask?.text ?? (said && !said.you ? firstLine(said.text, 280).replace(/[*_`]+/g, '') : last ? headlineOf(last) : 'I haven’t run yet.');
  const { main } = splitSaid(words);
  const at = ask?.at ?? said?.at ?? last?.endedAt;
  return (
    <div className={`${w.number} ${s.says}`} data-tall={tall || undefined}>
      <div className={`${sea.pod} ${s.pod}`}>
        <Swell wave="back" className={sea.waveBack!} />
        <span>
          <Speaks.Provider value={false}>
            <Filler item={item} size={tall ? 128 : 92} mood={mood} />
          </Speaks.Provider>
        </span>
        <Swell wave="front" className={sea.waveFront!} />
        <i />
      </div>
      <div className={s.said}>
        <small>
          {me.name}
          {at ? <time>{ago(at)}</time> : null}
        </small>
        <p>{main}</p>
        {ask ? <Answers sentinel={item} askId={ask.id} size={tall ? 'large' : 'slim'} /> : null}
      </div>
    </div>
  );
}

/** Who runs next: the soonest in person with its time, the others under it. */
export function Next({ tile, state, titleInput }: KindProps & { titleInput?: ReactNode }) {
  const now = useClock(true, 30_000);
  const a = useSentinelActions();
  const dark = useDark();
  const rows = state.items
    .flatMap((x) => (state.nextAt[x.id] !== undefined && !x.paused ? [{ x, at: state.nextAt[x.id]! }] : []))
    .sort((p, q) => p.at - q.at)
    .slice(0, tile.height === 2 ? 5 : 1);
  const first = rows[0];
  const title = <span className={w.label}>{titleInput ?? <span>{tileCaption(state, tile).title}</span>}</span>;
  if (!first)
    return (
      <div className={w.number}>
        <div className={w.words}>{title}</div>
        <Nothing>Nobody has a time to run</Nothing>
      </div>
    );
  return (
    <div className={`${w.number} ${s.next}`} data-room="wide" style={coatStyle(botOf(first.x).tint, dark)}>
      <div className={s.soonest}>
        <div className={w.words}>
          {title}
          <strong className={w.value} style={{ '--chars': 8 } as React.CSSProperties}>
            {nextText(first.at, now)}
          </strong>
          <span className={w.change}>{first.x.name}</span>
        </div>
        <div className={`${sea.pod} ${s.pod}`}>
          <Swell wave="back" className={sea.waveBack!} />
          <span>
            <Filler item={first.x} size={78} />
          </span>
          <Swell wave="front" className={sea.waveFront!} />
          <i />
        </div>
      </div>
      {rows.length > 1 ? (
        <ol>
          {rows.slice(1).map(({ x, at }) => (
            <li key={x.id}>
              <button type="button" onClick={() => a.open(x.id)}>
                <CreatureFace bot={botOf(x)} mood="idle" size={26} />
                <span>{x.name}</span>
                <time>{nextText(at, now)}</time>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
