import { AnimatePresence, motion } from 'motion/react';
import { type ReactNode, useState } from 'react';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Spark } from '../../components/views/Stats.js';
import type { Mood } from '@beluga/shared/creature.js';
import { useDark } from '../../lib/use-dark.js';
import { Creature, coatStyle } from '../../sentinel/bot/Creature.js';
import f from '../../sentinel/bot/found.module.css';
import { TRIGGER_ICON } from '../../sentinel/sentinel-model.js';
import { SPRING } from '../fx.js';
import { TOUR_SENTINELS } from '../sentinel-tour.js';
import { useBeatControl } from './use-beats.js';
import t from './tour-scenes.module.css';
import n from './sentinel-scene.module.css';

/**
 * Sentinel as you meet it (BLG-1807): a few of them along the top, and one in the water. You tell it
 * what you want in a sentence, it swims off to do it, and when its moment comes it is back with
 * what it found and something to tap. Pick another, or tap an answer; left alone they take turns.
 * The characters, the bubble and the number are the app's own.
 */

// Beats: what you say · it has it · off to work, the moment comes · back with something · your tap · what it says.
const BEATS = [1300, 1500, 1900, 4600, 900, 2600] as const;
const [GOT_IT, AWAY, FOUND, TAPPED, DONE] = [1, 2, 3, 4, 5] as const;
const MOODS: readonly Mood[] = ['idle', 'happy', 'working', 'asking', 'working', 'happy'];

/** Something said: yours from the left, its from its side. */
function Said({ mine, children }: { readonly mine?: boolean; readonly children: ReactNode }) {
  return (
    <motion.div layout="position" className={n.said} data-mine={mine ? '' : undefined} initial={{ opacity: 0, y: 14, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={SPRING}>
      {children}
    </motion.div>
  );
}

export function Sentinel() {
  const [at, setAt] = useState(0);
  const [tapped, setTapped] = useState(0);
  // It waits while you look for the answer you want.
  const [held, setHeld] = useState(false);
  const { beat, go, still } = useBeatControl(BEATS, { rest: FOUND, paused: held, onLoop: () => (setAt((a) => (a + 1) % TOUR_SENTINELS.length), setTapped(0)) });
  const dark = useDark();
  const x = TOUR_SENTINELS[at]!;
  const pick = (i: number): void => {
    setAt(i);
    setTapped(0);
    setHeld(false);
    go(still ? FOUND : 0);
  };
  const answer = (i: number): void => {
    setTapped(i);
    setHeld(false);
    go(still ? DONE : TAPPED);
  };
  return (
    <div className={`${t.stage} ${n.sea}`} style={coatStyle(x.bot.tint, dark)}>
      <div className={n.pod} role="radiogroup" aria-label="Pod">
        {TOUR_SENTINELS.map((one, i) => (
          <button key={one.id} type="button" role="radio" aria-checked={i === at} aria-label={`${one.bot.name}: ${one.job}`} className={n.one} onClick={() => pick(i)}>
            <Creature bot={one.bot} size={58} mood={i === at ? 'happy' : 'idle'} still />
            <strong>{one.bot.name}</strong>
            <span>{one.job}</span>
            {i === at ? <motion.i layoutId="sentinel-pick" className={n.on} transition={SPRING} /> : null}
          </button>
        ))}
      </div>
      <div className={n.talk}>
        <div key={x.id} className={n.lines}>
          <Said mine>{x.you}</Said>
          {beat >= GOT_IT ? <Said>{x.gotIt}</Said> : null}
          {beat >= AWAY ? (
            <motion.p layout="position" className={n.moment} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ layout: SPRING, opacity: { duration: 0.5, delay: still ? 0 : 0.7 } }}>
              <Icon name={TRIGGER_ICON[x.trigger]} size={11} /> {x.moment}
            </motion.p>
          ) : null}
          {beat >= FOUND ? (
            <Said>
              {x.found}
              {x.number ? (
                <div className={f.found}>
                  <div className={f.one}>
                    <span className={f.label}>{x.number.label}</span>
                    <span className={f.value}>{x.number.value}</span>
                    <span className={f.change} data-tone="good">
                      {x.number.change}
                    </span>
                    <Spark values={x.number.points} good />
                  </div>
                </div>
              ) : null}
              {beat === FOUND ? (
                <div className={n.answers} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
                  {x.answers.map((a, i) => (
                    <Button key={a.label} size="small" {...(i ? {} : { variant: 'primary' as const })} onClick={() => answer(i)}>
                      {a.label}
                    </Button>
                  ))}
                </div>
              ) : null}
            </Said>
          ) : null}
          {beat >= TAPPED ? <Said mine>{x.answers[tapped]!.label}</Said> : null}
          {beat >= DONE ? <Said>{x.answers[tapped]!.then}</Said> : null}
        </div>
        <div className={n.water}>
          <AnimatePresence mode="wait" initial={false}>
            {/* It looks at what it says. Off to work it turns round and swims away; back it comes the same way. */}
            {beat === AWAY && !still ? null : (
              <motion.div
                key={x.id}
                initial={{ x: 230, scaleX: -1, rotate: -7 }}
                animate={{ x: 0, scaleX: -1, rotate: 0, transition: { type: 'spring', stiffness: 70, damping: 14 } }}
                exit={{ x: [0, 0, 250], scaleX: [-1, 1, 1], rotate: [0, -3, 4], transition: { duration: 0.95, times: [0, 0.26, 1], ease: ['easeOut', 'easeIn'] } }}
              >
                <Creature bot={x.bot} size={168} mood={MOODS[beat]!} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
