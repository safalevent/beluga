import { useEffect, useId, useMemo } from 'react';
import { Platform } from 'react-native';
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Circle, ClipPath, Defs, G, Path } from 'react-native-svg';
import { MOODS, type Mood, draw, lookOf } from '../../../src/shared/creature';
import type { BotView } from '../lib/link/protocol';
import { scheme } from '../lib/theme';

/**
 * A sentinel's character (docs/sentinel-bots.md): the same drawing as on the computer
 * (src/shared/creature.ts). It swims while it works and breathes slowly asleep, moved as one picture;
 * else it holds still. Small, it is its face close up. What a newer computer draws that this phone
 * doesn't know is drawn plainer.
 */
const HIDDEN = Platform.OS === 'web' ? { 'aria-hidden': true } : { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const };
/** Below this the whole animal would be a smudge. */
const CLOSE_UP = 40;

export function Creature({ bot, size, still }: { readonly bot: Pick<BotView, 'species' | 'tint' | 'wears' | 'mood'>; readonly size: number; readonly still?: boolean }) {
  const mood: Mood = MOODS.find((v) => v === bot.mood) ?? 'idle';
  const clip = useId();
  const near = size < CLOSE_UP;
  const dark = scheme === 'dark';
  const picture = useMemo(() => draw(lookOf(bot), mood, dark, near || size < 60), [bot.species, bot.tint, bot.wears, mood, dark, near, size]);
  const box = near ? picture.face : picture.whole;
  const [, , w, h] = box.split(' ').map(Number);

  const swim = useSharedValue(0);
  const reduced = useReducedMotion();
  const moves = !still && !near && !reduced && (mood === 'working' || mood === 'asleep');
  useEffect(() => {
    if (moves) swim.value = withRepeat(withTiming(1, { duration: mood === 'working' ? 1_100 : 2_600, easing: Easing.inOut(Easing.sin) }), -1, true);
    else {
      cancelAnimation(swim);
      swim.value = withTiming(0, { duration: 200 });
    }
    return () => cancelAnimation(swim);
  }, [moves, mood]);
  const style = useAnimatedStyle(() => (mood === 'working' ? { transform: [{ translateY: (0.5 - swim.value) * size * 0.05 }, { rotate: `${(0.5 - swim.value) * 4}deg` }] } : { transform: [{ scaleY: 1 + swim.value * 0.025 }] }));

  return (
    <Animated.View style={[near ? { borderRadius: size * 0.3, overflow: 'hidden', backgroundColor: `${picture.coat.body}${dark ? '4d' : '4a'}` } : undefined, style]}>
      <Svg width={size} height={(size * h!) / w!} viewBox={box} {...HIDDEN}>
        <Defs>
          <ClipPath id={clip}>
            <Path d={picture.outline} />
          </ClipPath>
        </Defs>
        <G transform={picture.pose}>
          {picture.layers.map((l) => (
            <G key={l.key} {...(l.cut ? { clipPath: `url(#${clip})` } : {})} {...(l.place ? { transform: l.place } : {})}>
              {l.strokes.map((s, i) => (
                <Path key={i} d={s.d} fill={s.fill ?? 'none'} {...(s.stroke ? { stroke: s.stroke, strokeWidth: s.width, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const } : {})} {...(s.opacity ? { opacity: s.opacity } : {})} />
              ))}
            </G>
          ))}
        </G>
        {mood === 'asleep' && size >= 48 ? (
          <G opacity={0.6} fill="none" stroke={picture.coat.line} strokeWidth={1.5}>
            <Circle cx={104} cy={4} r={2.4} />
            <Circle cx={110} cy={-4} r={3.4} />
          </G>
        ) : null}
      </Svg>
    </Animated.View>
  );
}
