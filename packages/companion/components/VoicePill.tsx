import { useEffect } from 'react';
import Animated, { Easing, FadeOut, type SharedValue, useAnimatedProps, useAnimatedStyle, useFrameCallback, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { PILL_BARS, PILL_KEEP_MS, pillEase, type PillLevel, pillTarget } from '../../../src/shared/voice-pill';
import { color } from '../lib/theme';

/**
 * Your voice as bars, as on the desktop (src/shared/voice-pill.ts): it comes in at the middle and ripples
 * out to both ends, in the text's own colour, on the field itself. Getting ready or writing the last of it
 * down, a slow wave passes through. The bars are one path, moved on the UI thread each frame: no React
 * render while you speak. Still for reduced motion.
 */

const AnimatedPath = Animated.createAnimatedComponent(Path);
const OPEN_MS = 280;
/** The bars at rest (reduced motion): the shape of a voice, not moving. */
const RESTING: readonly PillLevel[] = [{ at: 0, level: 0.5 }];

export function VoicePill({ level, listening, height = 24 }: { readonly level: SharedValue<number>; readonly listening: boolean; readonly height?: number }) {
  const still = useReducedMotion();
  const width = Math.round(height * 5.2);
  const step = width / PILL_BARS;
  const bar = step * 0.5;
  const left = (width - step * (PILL_BARS - 1)) / 2;
  const tall = height - bar - 1;

  const on = useSharedValue(listening ? 1 : 0);
  useEffect(() => {
    on.value = listening ? 1 : 0;
  }, [listening]);
  const levels = useSharedValue<PillLevel[]>([]);
  const bars = useSharedValue<number[]>(Array.from({ length: PILL_BARS }, (_, i) => (still ? pillTarget(i, 1000, RESTING, true) : 0)));
  useFrameCallback((f) => {
    const now = f.timestamp;
    const dt = Math.min(50, f.timeSincePreviousFrame ?? 16);
    const heard = levels.value.filter((l) => now - l.at < PILL_KEEP_MS);
    heard.push({ at: now, level: level.value });
    levels.value = heard;
    bars.value = bars.value.map((b, i) => pillEase(b, pillTarget(i, now, heard, on.value === 1), dt));
  }, !still);

  const open = useSharedValue(still ? 1 : 0);
  useEffect(() => {
    if (!still) open.value = withTiming(1, { duration: OPEN_MS, easing: Easing.out(Easing.cubic) });
  }, []);
  const arrive = useAnimatedStyle(() => ({ opacity: open.value, transform: [{ scaleX: 0.55 + 0.45 * open.value }] }));
  const path = useAnimatedProps(() => {
    let d = '';
    for (let i = 0; i < bars.value.length; i++) {
      const x = left + i * step;
      // Never quite nothing long: Android draws no round cap on an empty line.
      const half = Math.max(0.05, (bars.value[i]! * tall) / 2);
      d += `M${x.toFixed(2)} ${(height / 2 - half).toFixed(2)}V${(height / 2 + half).toFixed(2)}`;
    }
    return { d };
  });
  return (
    <Animated.View exiting={still ? undefined : FadeOut.duration(140)} style={[{ width, height, transformOrigin: 'left' }, arrive]}>
      <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <Defs>
          <LinearGradient id="voice-pill" x1={left} y1={0} x2={width - left} y2={0} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor={color.text} stopOpacity={0.25} />
            <Stop offset="0.32" stopColor={color.text} stopOpacity={0.9} />
            <Stop offset="0.68" stopColor={color.text} stopOpacity={0.9} />
            <Stop offset="1" stopColor={color.text} stopOpacity={0.25} />
          </LinearGradient>
        </Defs>
        <AnimatedPath animatedProps={path} stroke="url(#voice-pill)" strokeWidth={bar} strokeLinecap="round" fill="none" />
      </Svg>
    </Animated.View>
  );
}
