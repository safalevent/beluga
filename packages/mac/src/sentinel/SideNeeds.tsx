import { useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { SentinelState } from '@beluga/core/sentinel/model.js';
import { Icon } from '../components/Icon.js';
import { useApp } from '../lib/beluga.js';
import { useDark } from '../lib/use-dark.js';
import { useClock } from '../lib/window-active.js';
import { AtAGlance } from './bot/AtAGlance.js';
import { CreatureFace, coatStyle } from './bot/Creature.js';
import { Settle, useWaiting } from './bot/Waiting.js';
import { Water } from './bot/Water.js';
import { type Need, needsOf } from './sentinel-model.js';
import { useSentinelActions } from './use-sentinel.js';
import s from './side-needs.module.css';

/**
 * Who waits for you, in the sidebar wherever you are in the pod: what each asks, in its words, and
 * the one you are at with its answers. The same as its card on the page, small. One is open at a
 * time (the first, until you turn to another), so the list below stays where you can reach it.
 */
export function SideNeeds({ needs, state }: { needs: readonly Need[]; state: SentinelState }) {
  const [picked, setPicked] = useState<string>();
  const now = useClock(true, 30_000);
  const viewed = useApp((st) => (st.view.kind === 'sentinel_page' ? st.view.id : undefined));
  // The one whose page you are on is answered there.
  const open = needs.find((n) => n.sentinel.id === picked) ?? needs.find((n) => n.sentinel.id !== viewed) ?? needs[0];
  return (
    <div className={s.list} role="list" aria-label="Needs you">
      {needs.map((n) => (
        <One key={n.sentinel.id} need={n} state={state} now={now} open={n === open} selected={n.sentinel.id === viewed} onPick={() => setPicked(n.sentinel.id)} />
      ))}
    </div>
  );
}

function One({ need, state, now, open, selected, onPick }: { need: Need; state: SentinelState; now: number; open: boolean; selected: boolean; onPick: () => void }) {
  const a = useSentinelActions();
  const dark = useDark();
  const item = need.sentinel;
  const me = botOf(item);
  const mood = need.kind === 'failing' || need.kind === 'trouble' ? 'sorry' : 'asking';
  const w = useWaiting(item, need, state, now);
  return (
    <div role="listitem" className={s.one} data-open={open || undefined} data-selected={selected || undefined} data-sentinel-row={item.id} data-need={need.kind} style={coatStyle(me.tint, dark)}>
      <button type="button" className={s.head} aria-current={selected ? 'page' : undefined} title={`${me.name} · ${item.name}`} onClick={() => (onPick(), a.open(item.id))}>
        <span className={s.face}>
          <CreatureFace bot={me} mood={mood} size={26} />
        </span>
        <span className={s.text}>
          <span className={s.who}>
            {me.name}
            <span>{item.name}</span>
          </span>
          <span className={s.asks}>{w.main}</span>
        </span>
      </button>
      {/* Shown without going there: turn to it. */}
      {open ? null : (
        <button type="button" className={s.turn} aria-label={`Answer ${me.name}`} title="Answer" onClick={onPick}>
          <Icon name="chevronDown" size={11} />
        </button>
      )}
      <div className={s.fold} {...(open ? {} : { inert: true })}>
        <div>
          <div className={s.more}>
            {w.done ? (
              <span className={s.done}>
                <Icon name="check" size={11} />
                {w.done.at(-1)}
              </span>
            ) : w.about ? (
              <AtAGlance of={w.about} big />
            ) : w.why ? (
              <span className={s.why}>{w.why}</span>
            ) : null}
            <Settle need={need} slim />
          </div>
        </div>
      </div>
      <Water className={s.water} />
    </div>
  );
}
