import { useMemo } from 'react';
import type { Mood } from '@beluga/shared/creature.js';
import { seaBars, seaShape } from '@beluga/shared/sea-chart.js';
import { Creature, type CreatureProps } from '../bot/Creature.js';
import { useBox } from './Sea.js';
import s from './sea.module.css';

/**
 * A widget's water where nothing moves and nothing is asked of Beluga: on the desktop
 * (desktile/DeskTile.tsx), from the points alone. `share`: a goal's tank, filled so far; `bars`:
 * values that stand beside each other.
 */
export function StillSea({ points, bot, mood = 'idle', whale, top, share, bars }: { points: readonly number[]; bot: CreatureProps['bot'] | undefined; mood?: Mood; whale: number; top: number; share?: number | undefined; bars?: boolean | undefined }) {
  const { ref, width, height } = useBox();
  const drawn = useMemo(() => {
    if (!width || !height) return undefined;
    // A tank is calm water as high as it is full.
    if (share !== undefined) {
      const level = height * (0.09 + Math.max(0, Math.min(1.1, share)) * 0.53);
      return { sea: seaShape([1, 1], { width, height, top: height - level, floor: 0, right: whale * 0.62 + 10 }) };
    }
    if (bars) return { bars: seaBars(points.slice(-Math.max(4, Math.floor(width / 16))), { width: width - 20, height, top, floor: 12, right: 0 }) };
    return { sea: seaShape(points.slice(-24), { width, height, top, floor: Math.min(18, height * 0.2), right: whale * 0.62 + 8 }) };
  }, [points, width, height, whale, top, share, bars]);
  const last = drawn?.sea?.last;
  return (
    <div ref={ref} className={s.sea} aria-hidden="true">
      {drawn?.sea ? (
        <>
          <svg className={s.layer} width={width} height={height}>
            <path className={s.behind} d={drawn.sea.back} />
          </svg>
          {bot && last ? (
            <span className={s.floats} style={{ transform: `translate(${(last.x - whale / 2).toFixed(1)}px, ${(last.y - height + whale * 0.17).toFixed(1)}px) rotate(${drawn.sea.tilt.toFixed(1)}deg)` }}>
              <Creature bot={bot} mood={mood} size={whale} still />
            </span>
          ) : null}
          <svg className={s.layer} width={width} height={height}>
            <path className={s.water} d={drawn.sea.fill} />
            <path className={s.surface} d={drawn.sea.line} />
          </svg>
        </>
      ) : null}
      {drawn?.bars ? (
        <>
          <svg className={s.layer} width={width} height={height}>
            <g transform="translate(10 0)">
              {drawn.bars.map((b, i) => (
                <rect key={i} className={s.bar} data-newest={i === drawn.bars!.length - 1 ? '' : undefined} x={b.x} y={b.y} width={b.width} height={b.height + 14} rx={Math.min(5, b.width / 2.4)} />
              ))}
            </g>
          </svg>
          <span className={s.floor} style={{ height: 12 }} />
        </>
      ) : null}
    </div>
  );
}
