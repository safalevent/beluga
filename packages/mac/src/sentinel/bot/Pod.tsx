import { useMemo, useState } from 'react';
import { botChannel, botOf, isNewborn } from '@beluga/core/sentinel/bot.js';
import { type Sentinel, type SentinelState, lastRunOf, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { ActionsContext } from '../../components/SpecMenu.js';
import { IconButton, Tip, cx } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { useDark } from '../../lib/use-dark.js';
import { ago } from '../../tasks/tasks-model.js';
import { PlaceTag, useShareItem } from '../place.js';
import { TRIGGER_ICON, headlineOf, needsOf, nextText, type Need } from '../sentinel-model.js';
import { sentinelMenu, useSentinelActions } from '../use-sentinel.js';
import { AtAGlance, Floor } from './AtAGlance.js';
import { Creature, coatStyle } from './Creature.js';
import { glanceOf, splitSaid } from './glance.js';
import { roll } from './LookPicker.js';
import { fitting, sharesOf, useWidth } from './rows.js';
import { useMood } from './use-mood.js';
import { Settle, plainOf, useOwnWords, useWaiting } from './Waiting.js';
import { Water } from './Water.js';
import s from './pod.module.css';

/** The least a card can be wide, and the room between two. */
const BIG = 430;
const SMALL = 236;
const GAP = 12;
const FEW = 2;

/**
 * Every sentinel as itself. Who waits for you comes first and big, with what it asks and the answer
 * right there. The ones that are awake are small: a picture of what they do, and when they are next.
 * The sleeping ones are a line of faces. Every row is full, whatever the window's width.
 */
export function Pod({ items, state, now, next }: { items: readonly Sentinel[]; state: SentinelState; now: number; /** With the next one among them. */ next: boolean }) {
  const { waiting, awake, asleep } = useMemo(() => {
    const needs = new Map(needsOf(state).map((n) => [n.sentinel.id, n]));
    const soon = (x: Sentinel): number => state.nextAt[x.id] ?? Infinity;
    const calls = (x: Sentinel): boolean => needs.has(x.id);
    const asleep = items.filter((x) => !calls(x) && x.paused);
    return {
      waiting: [...needs.values()].filter((n) => items.some((x) => x.id === n.sentinel.id)).map((need) => ({ item: need.sentinel, need })),
      // One or two that sleep lie down among the others; more have rows of their own.
      awake: [...items.filter((x) => !calls(x) && !x.paused).sort((x, y) => soon(x) - soon(y)), ...(asleep.length <= FEW ? asleep : [])],
      asleep: asleep.length <= FEW ? [] : asleep,
    };
  }, [items, state]);
  const [box, width] = useWidth();
  const big = sharesOf(waiting.length, fitting(width, BIG, GAP));
  const small = sharesOf(awake.length + (next ? 1 : 0), fitting(width, SMALL, GAP));
  const beds = sharesOf(asleep.length, fitting(width, SMALL, GAP));
  return (
    <div ref={box} className={s.pod}>
      {waiting.length ? (
        <div className={s.rows} role="list" aria-label="Needs you">
          {waiting.map(({ item, need }, i) => (
            <Waits key={item.id} item={item} need={need} state={state} now={now} share={big[i] ?? 1} />
          ))}
        </div>
      ) : null}
      {awake.length || next ? (
        <div className={s.rows} role="list" aria-label="Awake">
          {next ? <Next items={items} share={small[0] ?? 1} /> : null}
          {awake.map((item, i) => (
            <Awake key={item.id} item={item} state={state} now={now} share={small[i + (next ? 1 : 0)] ?? 1} />
          ))}
        </div>
      ) : null}
      {asleep.length ? (
        <div className={s.rows} role="list" aria-label="Asleep">
          {asleep.map((item, i) => (
            <Asleep key={item.id} item={item} state={state} share={beds[i] ?? 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A card opens its chat, by a click or the keyboard; what is on it does its own thing. */
function Card({ item, state, need, share, className, children }: { item: Sentinel; state: SentinelState; need?: Need['kind']; share?: number; className: string | undefined; children: React.ReactNode }) {
  const a = useSentinelActions();
  const shares = useShareItem();
  const dark = useDark();
  const me = botOf(item);
  return (
    <ActionsContext items={() => sentinelMenu(item, lastRunOf(state, item.id), a, shares(item))}>
      <div
        role="listitem"
        tabIndex={0}
        className={cx(s.card, className)}
        style={{ ...coatStyle(me.tint, dark), ...(share ? ({ '--share': share } as React.CSSProperties) : {}) }}
        data-perk
        data-sentinel={item.id}
        data-need={need}
        data-alone={share === 1 || undefined}
        data-asleep={item.paused || undefined}
        aria-label={`${me.name}: ${item.name}`}
        onClick={() => a.open(item.id)}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            a.open(item.id);
          }
        }}
      >
        {children}
      </div>
    </ActionsContext>
  );
}

const Unread = ({ item }: { item: Sentinel }) => {
  const n = useApp((st) => st.unread[botChannel(item.id)] ?? 0);
  return n ? (
    <span className={s.unread} aria-label={`${n} new`}>
      {n > 9 ? '9+' : n}
    </span>
  ) : null;
};

/** One that waits for you: it, in its own water, with what it asks and one picture of what it is about; under it, the answers. */
function Waits({ item, need, state, now, share }: { item: Sentinel; need: Need; state: SentinelState; now: number; share: number }) {
  const a = useSentinelActions();
  const me = botOf(item);
  const mood = useMood(item);
  const w = useWaiting(item, need, state, now);
  return (
    <Card item={item} state={state} need={need.kind} share={share} className={s.waits}>
      <div className={s.sea}>
        <Water />
        <span className={s.stage}>
          <Creature bot={me} mood={mood} size={share === 1 ? 160 : 132} />
        </span>
        <div className={s.asks} title={w.at ? ago(w.at, now) : undefined}>
          <span className={s.names}>
            <strong>{me.name}</strong>
            {isNewborn(item) ? null : <span className={s.job}>{item.name}</span>}
            <PlaceTag item={item} />
          </span>
          <span className={s.main}>{w.main}</span>
          {w.why ? <span className={s.why}>{w.why}</span> : null}
          {w.done ? (
            <span className={s.trail} role="list" aria-label="What is done">
              {w.done.map((x) => (
                <span key={x} role="listitem">
                  <Icon name="check" size={11} />
                  {x}
                </span>
              ))}
            </span>
          ) : null}
          {w.about ? <AtAGlance of={w.about} big onRun={a.openRun} /> : null}
        </div>
      </div>
      <Settle need={need} />
    </Card>
  );
}

/** One at its job, as a widget: it, the number it keeps, and where that came from as the floor it swims on. */
function Awake({ item, state, now, share }: { item: Sentinel; state: SentinelState; now: number; share: number }) {
  const a = useSentinelActions();
  const me = botOf(item);
  const mood = useMood(item);
  const last = lastRunOf(state, item.id);
  const said = useOwnWords(item, last);
  const about = glanceOf(state, item, now);
  const thinking = state.thinking?.[item.id] !== undefined;
  const theirs = item.from?.edit === false;
  const counts = about?.kind === 'number' || (about?.kind === 'bars' && (about.kept || !said)) || about?.kind === 'steps';
  // A number says it all; else its last words, on a line or two.
  const words = isNewborn(item) ? 'What should I do for you?' : thinking ? 'Thinking…' : counts ? undefined : said ? splitSaid(plainOf(said.text)).main : last ? headlineOf(last) : undefined;
  return (
    <Card item={item} state={state} share={share} className={s.awake}>
      <span className={s.top}>
        <span className={s.small}>
          <Creature bot={me} mood={mood} size={70} />
          <Unread item={item} />
        </span>
        <span className={s.who}>
          <strong>{me.name}</strong>
          <span className={s.job}>{isNewborn(item) ? 'New' : item.name}</span>
        </span>
        <PlaceTag item={item} />
      </span>
      <span className={s.shows}>
        {counts ? <AtAGlance of={about} said={item.name} /> : <span className={s.words}>{words}</span>}
        {isNewborn(item) || theirs || mood === 'working' ? null : item.paused ? (
          <Wake item={item} />
        ) : (
          <Runs item={item} state={state} now={now} />
        )}
      </span>
      {about?.kind === 'number' || about?.kind === 'bars' ? <Floor of={about} /> : <Water className={s.shallow} />}
    </Card>
  );
}

/** The next one, always there: only its back shows, and it looks up when you come near. A click is where it starts. */
function Next({ items, share }: { items: readonly Sentinel[]; share: number }) {
  const a = useSentinelActions();
  const dark = useDark();
  const [bot] = useState(() => roll(items.map(botOf)));
  return (
    <button type="button" role="listitem" className={cx(s.card, s.nextOne)} style={{ ...coatStyle(bot.tint, dark), '--share': share } as React.CSSProperties} aria-label="New Whale" onClick={() => a.openNew()}>
      <span className={s.nextWords}>
        <strong>New Whale</strong>
        <span>Someone for another job?</span>
      </span>
      <span className={s.nextUp}>
        <Creature bot={bot} mood="idle" size={112} />
      </span>
      <Water />
      <span className={s.nextGo} aria-hidden="true">
        <Icon name="plus" size={18} />
      </span>
    </button>
  );
}

/** One that sleeps: its face and name. Point at it to wake it. */
function Asleep({ item, state, share }: { item: Sentinel; state: SentinelState; share: number }) {
  const me = botOf(item);
  return (
    <Card item={item} state={state} share={share} className={s.bunk}>
      <Creature bot={me} mood="asleep" size={48} />
      <span className={s.who}>
        <strong>{me.name}</strong>
        <span className={s.job}>{item.name}</span>
      </span>
      {item.from?.edit === false ? null : <Wake item={item} />}
    </Card>
  );
}

function Wake({ item }: { item: Sentinel }) {
  const a = useSentinelActions();
  return (
    <button type="button" className={s.wake} onClick={(e) => (e.stopPropagation(), void a.setPaused(item, false))}>
      Wake
    </button>
  );
}

/** Run it now; the ring around it closes as its next time comes, and says when. Point at the time to let it sleep instead. */
function Runs({ item, state, now }: { item: Sentinel; state: SentinelState; now: number }) {
  const a = useSentinelActions();
  const me = botOf(item);
  const next = state.nextAt[item.id];
  const last = lastRunOf(state, item.id);
  const from = last?.startedAt ?? (next ?? now) - 86_400_000;
  const gone = next === undefined ? 0 : Math.min(1, Math.max(0, (now - from) / Math.max(1, next - from)));
  const starts = scheduleSentence(item.trigger, (id) => state.items.find((x) => x.id === id)?.name);
  return (
    <span className={s.runs}>
      <span className={s.when}>
        {next === undefined ? <Icon name={TRIGGER_ICON[item.trigger.kind]} size={13} /> : <span>{nextText(next, now).replace('tomorrow ', '')}</span>}
        <IconButton size="small" icon="pause" label={`Let ${me.name} Sleep`} onClick={(e: React.MouseEvent) => (e.stopPropagation(), void a.setPaused(item, true))} />
      </span>
      <Tip label={`Run Now · ${next === undefined ? starts : `next ${nextText(next, now)}`}`}>
        <button type="button" className={s.play} aria-label="Run Now" onClick={(e) => (e.stopPropagation(), void a.runNow(item))}>
          <svg viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="16.5" />
            {gone ? <circle cx="18" cy="18" r="16.5" pathLength={100} strokeDasharray={`${Math.max(3, gone * 100)} 100`} /> : null}
          </svg>
          <Icon name="play" size={14} />
        </button>
      </Tip>
    </span>
  );
}
