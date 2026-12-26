import { type ReactNode, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { type CreatureTint, coatOf, lookOf } from '../../../src/shared/creature';
import { type SeaColors, nearestTo, seaBars, seaColors, seaShape } from '../../../src/shared/sea-chart';
import type { BotView } from '../lib/link/protocol';
import { color, scheme, type } from '../lib/theme';
import { Creature } from './Creature';

/**
 * A widget's water on the phone (docs/sentinel-bots.md, How a widget looks), from the same geometry
 * as the computer's (src/shared/sea-chart.ts): a number's history is the surface and its whale floats
 * on the newest value, a goal is a tank that fills, days are bars that stand in it. It holds still.
 */
export const colorsOf = (bot: Pick<BotView, 'species' | 'tint'> | undefined): SeaColors => {
  const tint: CreatureTint = bot ? lookOf(bot).tint : 'steel';
  return seaColors(coatOf(tint, scheme === 'dark'), color.card, scheme === 'dark');
};

const Fill = ({ children }: { children: ReactNode }) => <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} pointerEvents="none">{children}</View>;

/** `onAt`: a finger on it reads what the number was there; it lifts: now again. */
export function Sea({ points, bot, w, h, top, left = 0, whale, onAt }: { points: readonly number[]; bot: BotView | undefined; w: number; h: number; top: number; left?: number; whale: number; onAt?: (i: number | undefined) => void }) {
  const c = colorsOf(bot);
  const [at, setAt] = useState<number>();
  const sea = useMemo(() => seaShape(points, { width: w, height: h, top, left, floor: Math.min(26, h * 0.24), right: bot ? whale * 0.62 + 8 : 12 }), [points, w, h, top, left, whale, bot]);
  const point = (i: number | undefined) => (setAt(i), onAt?.(i));
  const touch = (x: number) => point(nearestTo(sea.at, x).i);
  const pointed = at === undefined ? undefined : sea.at.find((p) => p.i === at);
  return (
    <View
      style={{ position: 'absolute', top: 0, left: 0, width: w, height: h }}
      {...(onAt && points.length > 2
        ? {
            onMoveShouldSetResponder: (e) => Math.abs(e.nativeEvent.locationX) > 0,
            onStartShouldSetResponder: () => false,
            onResponderGrant: (e) => touch(e.nativeEvent.locationX),
            onResponderMove: (e) => touch(e.nativeEvent.locationX),
            onResponderRelease: () => point(undefined),
            onResponderTerminate: () => point(undefined),
          }
        : { pointerEvents: 'none' as const })}
    >
      <Fill>
        <Svg width={w} height={h}>
          <Path d={sea.back} fill={c.behind} />
        </Svg>
      </Fill>
      {bot ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: sea.last.x - whale / 2, bottom: h - sea.last.y - whale * 0.17, opacity: pointed && sea.last.x - pointed.x < whale * 0.5 && pointed.i !== sea.last.i ? 0.3 : 1, transform: [{ rotate: `${sea.tilt.toFixed(1)}deg` }] }}>
          <Creature bot={bot} size={whale} still />
        </View>
      ) : null}
      <Fill>
        <Svg width={w} height={h}>
          <Path d={sea.fill} fill={c.water} />
          <Path d={sea.line} fill="none" stroke={c.line} strokeWidth={1.75} strokeLinecap="round" />
          {pointed ? <Circle cx={pointed.x} cy={pointed.y} r={5} fill={color.card} stroke={c.line} strokeWidth={2.25} /> : null}
        </Svg>
      </Fill>
    </View>
  );
}

/** Values that stand beside each other: the highest named, the whale on the newest. */
export function SeaBars({ values, labels, words, bot, w, h, whale }: { values: readonly number[]; labels: readonly string[]; words: (v: number) => string; bot: BotView | undefined; w: number; h: number; whale: number }) {
  const c = colorsOf(bot);
  const [at, setAt] = useState<number>();
  const most = Math.max(4, Math.floor(w / 21));
  const shown = values.slice(-most);
  const names = labels.slice(-most);
  const bars = seaBars(shown, { width: w - 16, height: h, top: whale * 0.78 + 34, floor: 30, right: 0 });
  const newest = bars.at(-1);
  const highest = shown.reduce((best, v, i) => (v > shown[best]! ? i : best), 0);
  const told = at ?? highest;
  const every = Math.max(1, Math.ceil((shown.length * 52) / Math.max(1, w)));
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, width: w, height: h }}>
      <Fill>
        <Svg width={w} height={h}>
          {bars.map((b, i) => (
            <Rect key={i} x={b.x + 8} y={b.y} width={b.width} height={b.height + 14} rx={Math.min(6, b.width / 2.4)} fill={i === told ? c.line : i === bars.length - 1 ? c.newest : c.bar} opacity={i === told ? 0.8 : 1} />
          ))}
          <Rect x={0} y={h - 30} width={w} height={30} fill={c.behind} />
        </Svg>
      </Fill>
      {bot && newest ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: Math.min(w - whale - 4, 8 + newest.x + newest.width / 2 - whale / 2), bottom: h - newest.y - whale * 0.1 }}>
          <Creature bot={bot} size={whale} still />
        </View>
      ) : null}
      {bars.map((b, i) => (
        <Pressable key={i} onPress={() => setAt(at === i ? undefined : i)} accessibilityLabel={`${names[i] ?? ''}: ${words(shown[i]!)}`} style={{ position: 'absolute', top: 40, bottom: 0, left: 8 + b.x - 2, width: b.width + 4 }} />
      ))}
      {bars[told] && (told !== bars.length - 1 || !bot) ? (
        <Text pointerEvents="none" style={{ ...type.caption, position: 'absolute', width: 80, left: Math.max(4, Math.min(w - 84, 8 + bars[told].x + bars[told].width / 2 - 40)), top: bars[told].y - 19, textAlign: 'center', fontWeight: '700', color: color.text2, fontVariant: ['tabular-nums'] }}>
          {words(shown[told]!)}
        </Text>
      ) : null}
      {names.map((n, i) =>
        (names.length - 1 - i) % every ? null : (
          <Text key={i} pointerEvents="none" numberOfLines={1} style={{ ...type.caption, fontSize: 11.5, position: 'absolute', width: 60, left: Math.max(2, Math.min(w - 62, 8 + bars[i]!.x + bars[i]!.width / 2 - 30)), bottom: 8, textAlign: 'center', color: color.text2 }}>
            {n}
          </Text>
        ),
      )}
    </View>
  );
}

const EMPTY = 0.09;
const THERE = 0.62;
/** A goal: its tank, as full as it is reached. */
export function Tank({ share, of, bot, w, h, whale }: { share: number; of?: string | undefined; bot: BotView | undefined; w: number; h: number; whale: number }) {
  const c = colorsOf(bot);
  const level = h * (EMPTY + Math.max(0, Math.min(1.14, share)) * (THERE - EMPTY));
  const y = h - level;
  const wave = (dy: number, high: number, shift: number) => `M-4 ${y + dy}` + Array.from({ length: Math.ceil(w / 40) + 2 }, (_, i) => `Q${i * 40 + 16 + shift} ${y + dy + (i % 2 ? high : -high)} ${i * 40 + 36 + shift} ${y + dy}`).join('') + `V${h}H-4Z`;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, width: w, height: h }}>
      {of && share < 1 ? (
        <View style={{ position: 'absolute', left: w * 0.54, right: 0, top: h * (1 - THERE), borderTopWidth: 1.5, borderStyle: 'dashed', borderColor: c.line, opacity: 0.6 }} />
      ) : null}
      {of && share < 1 ? (
        <Text style={{ ...type.caption, position: 'absolute', right: 12, top: h * (1 - THERE) - 20, fontWeight: '600', color: color.text2 }}>{of}</Text>
      ) : null}
      <Svg style={{ position: 'absolute' }} width={w} height={h}>
        <Path d={wave(-6, 4, 14)} fill={c.behind} />
      </Svg>
      {bot ? (
        <View style={{ position: 'absolute', right: of ? w * 0.26 : 10, bottom: level - whale * 0.14 }}>
          <Creature bot={share >= 1 ? { ...bot, mood: 'happy' } : bot} size={whale} still />
        </View>
      ) : null}
      <Svg style={{ position: 'absolute' }} width={w} height={h}>
        <Path d={wave(0, 3, 0)} fill={c.water} />
      </Svg>
    </View>
  );
}

/** A strip of sea at the foot of something, with whoever is in it. */
export function Shore({ bots, w, h = 34, size, over, onPress }: { bots: readonly { readonly bot: BotView; readonly label: string; readonly key: string }[]; w: number; h?: number; size: number; over?: (i: number) => ReactNode; onPress?: (i: number) => void }) {
  // One of them: its own water. Several: nobody's in particular.
  const c = colorsOf(bots.length === 1 ? bots[0]!.bot : { species: 'beluga', tint: 'lagoon' });
  const wave = (y: number, high: number) => `M-4 ${y}` + Array.from({ length: Math.ceil(w / 60) + 2 }, (_, i) => `Q${i * 60 + 26} ${y + (i % 2 ? high : -high)} ${i * 60 + 56} ${y}`).join('') + `V${h + 14}H-4Z`;
  return (
    <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: h + 12 }} pointerEvents="box-none">
      <Svg style={{ position: 'absolute', bottom: 0 }} width={w} height={h + 12} pointerEvents="none">
        <Path d={wave(8, 4)} fill={c.behind} />
      </Svg>
      <View pointerEvents="box-none" style={{ position: 'absolute', left: 8, right: 8, bottom: h - size * 0.13, flexDirection: 'row', alignItems: 'flex-end', justifyContent: bots.length === 1 ? 'flex-end' : 'space-evenly' }}>
        {bots.map((b, i) => (
          <View key={b.key} style={{ alignItems: 'center' }} pointerEvents="box-none">
            {over?.(i)}
            <Pressable disabled={!onPress} onPress={() => onPress?.(i)} hitSlop={6} accessibilityRole="button" accessibilityLabel={b.label}>
              <Creature bot={b.bot} size={size} still />
              {b.bot.mood === 'asking' ? (
                <View style={{ position: 'absolute', top: -12, right: -6, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: color.card, borderWidth: 1, borderColor: color.hairline }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: color.text }}>?</Text>
                </View>
              ) : null}
            </Pressable>
          </View>
        ))}
      </View>
      <Svg style={{ position: 'absolute', bottom: 0 }} width={w} height={h + 2} pointerEvents="none">
        <Path d={wave(5, 3)} fill={c.water} />
      </Svg>
    </View>
  );
}
