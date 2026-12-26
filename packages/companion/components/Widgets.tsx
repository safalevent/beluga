import { router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import type { DashboardTileView, Topic } from '../lib/link/protocol';
import { color, scheme, type } from '../lib/theme';
import { mixed } from '../../../src/shared/sea-chart';
import { swatches } from '../lib/swatches';
import { Creature } from './Creature';
import { COMPARES, type CompareKey, compareOf, toneInkOf } from './tile-parts';
import { colorsOf, Sea, SeaBars, Shore, Tank } from './Sea';
import { nextText } from './when';
import { Press, T } from './ui';

/**
 * A dashboard's widgets on the phone, as the computer draws them (docs/sentinel-bots.md, How a widget
 * looks): one label, one large thing, one quiet line, and a picture that goes to the edges, with the
 * whale that keeps it in it. What is read rather than looked at (a table, an answer) stays in Dashboard.tsx.
 */
export const ROW = 156;
const RADIUS = 20;
export const pageOf = (topic: Topic): string => `/sentinel/${encodeURIComponent(topic.slice('sentinel:'.length))}`;
const open = (topic: Topic | undefined) => () => topic && router.push(pageOf(topic) as never);

/** The card a widget is on: a tap opens its whale. */
function Card({ w, h, topic, label, quiet, children }: { w: number; h: number; topic?: Topic | undefined; label: string; quiet?: boolean; children: ReactNode }) {
  const own = topic?.startsWith('sentinel:') ? topic : undefined;
  return (
    <Press scaleTo={0.985} disabled={!own} onPress={open(own)} accessibilityLabel={label} style={{ width: w, height: h }}>
      <View style={{ width: w, height: h, borderRadius: RADIUS, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: color.card, borderWidth: 1, borderColor: color.hairline, opacity: quiet ? 0.8 : 1 }}>{children}</View>
    </Press>
  );
}

const Label = ({ children }: { children: string }) => (
  <Text numberOfLines={1} style={{ ...type.caption, fontSize: 13.5, fontWeight: '600', color: color.text2 }}>
    {children}
  </Text>
);
const Large = ({ children, size = 30 }: { children: string; size?: number }) => (
  <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} style={{ fontSize: size, lineHeight: size * 1.2, fontWeight: '700', letterSpacing: -size * 0.03, color: color.text, fontVariant: ['tabular-nums'] }}>
    {children}
  </Text>
);
const Words = ({ children }: { children: ReactNode }) => (
  <View pointerEvents="none" style={{ paddingTop: 12, paddingHorizontal: 14, alignItems: 'flex-start' }}>
    {children}
  </View>
);

const WAITS: Record<string, string> = { paused: 'asleep', draft: 'turn it on first', gone: 'gone', waiting: 'waiting for its first run' };

/** A number and its history. Wide, a finger on the water reads what it was. */
export function NumberWidget({ t, compare, w, h = ROW }: { t: DashboardTileView; compare: CompareKey; w: number; h?: number }) {
  const wide = w > 220;
  const chart = t.chart?.series[0]?.points;
  const points = chart ? chart.map((p) => p[1]) : (t.trend ?? []);
  const [at, setAt] = useState<number>();
  const then = at !== undefined && chart ? chart[at] : undefined;
  const key = t.pinned ? compareOf(t.pinned) : compare;
  const d = t.deltas?.[key];
  const change = d?.change;
  const by = change?.replace(/ \([^)]*\)$/, '');
  const share = change && /\(([^)]*)\)$/.exec(change)?.[1];
  const value = then ? numberText(then[1], t.chart!.unit) : (t.value ?? (points.length ? numberText(points.at(-1)!, t.chart?.unit ?? 'plain') : '–'));
  const quiet = WAITS[t.state];
  return (
    <Card w={w} h={h} topic={t.topic} quiet={t.state !== 'ok'} label={`${t.name ?? t.title}: ${value}${change ? `, ${change}` : ''}`}>
      {points.length ? <Sea points={points.slice(wide ? -60 : -14)} bot={t.bot} w={w} h={h} top={wide ? 50 : 86} left={wide ? Math.min(w * 0.42, 170) : 0} whale={wide ? 60 : 48} {...(wide && chart ? { onAt: (i) => setAt(i === undefined ? undefined : i + Math.max(0, chart.length - 60)) } : {})} /> : null}
      <Words>
        <Label>{t.name ?? t.title}</Label>
        <Large size={wide ? 36 : 30}>{value}</Large>
        <Text numberOfLines={1} style={{ ...type.caption, color: color.text2 }}>
          {then ? new Date(then[0]).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' }) : change && change !== 'no change' ? (
            <>
              <Text style={{ fontWeight: '700', color: toneInkOf(d?.tone), fontVariant: ['tabular-nums'] }}>{`${by!.startsWith('+') ? '↑' : '↓'} ${(wide ? by! : (share ?? by!)).replace(/^[+−-]/, '')}`}</Text>
              {wide ? ` ${COMPARES.find((c) => c.key === key)!.vs.replace(/^vs /, 'from ')}` : ''}
            </>
          ) : (quiet ?? '')}
        </Text>
      </Words>
    </Card>
  );
}

/** A value as the computer writes it, for a point under a finger. */
export function numberText(v: number, unit: string): string {
  if (unit.startsWith('currency:')) return new Intl.NumberFormat(undefined, { style: 'currency', currency: unit.slice(9, 12).toUpperCase(), maximumFractionDigits: Math.abs(v) < 100 && v % 1 ? 2 : 0 }).format(v);
  const n = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(v);
  return unit === 'percent' ? `${n}%` : unit === 'ms' ? (v >= 10_000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`) : n;
}

function Goal({ t, w }: { t: DashboardTileView; w: number }) {
  const wide = w > 220;
  const share = t.goal?.share ?? 0;
  return (
    <Card w={w} h={ROW} topic={t.topic} quiet={t.state !== 'ok'} label={`${t.name ?? t.title}: ${t.value ?? ''}, ${Math.round(share * 100)}% of ${t.goal?.of ?? ''}`}>
      <Tank share={share} bot={t.bot} w={w} h={ROW} whale={wide ? 66 : 50} {...(wide && t.goal ? { of: t.goal.of } : {})} />
      <Words>
        <Label>{t.name ?? t.title}</Label>
        <Large size={wide ? 36 : 30}>{wide ? (t.value ?? '–') : `${Math.round(share * 100)}%`}</Large>
        <Text style={{ ...type.caption, color: color.text2 }}>{share >= 1 ? 'You are there' : wide ? `${Math.round(share * 100)}% of the way` : (t.value ?? '')}</Text>
      </Words>
    </Card>
  );
}

function Bars({ t, w }: { t: DashboardTileView; w: number }) {
  const c = t.chart!;
  return (
    <Card w={w} h={ROW + 24} topic={t.topic} quiet={t.state !== 'ok'} label={t.name ?? t.title}>
      <SeaBars values={c.series[0]!.points.map((p) => p[1])} labels={c.labels ?? []} words={(v) => numberText(v, c.unit)} bot={t.bot} w={w} h={ROW + 24} whale={48} />
      <Words>
        <Label>{t.name ?? t.title}</Label>
      </Words>
    </Card>
  );
}

/** Whether all is well: a sentence, who needs a look, and everyone in one sea with their last runs over them. */
function Status({ t, w }: { t: DashboardTileView; w: number }) {
  const pod = t.pod ?? [];
  const wrong = t.wrong ?? [];
  const swim = [...pod].sort((a, b) => Number(wrong.some((x) => x.topic === b.topic)) - Number(wrong.some((x) => x.topic === a.topic))).slice(0, Math.floor((w - 16) / 50));
  const says = !pod.length ? 'Nobody has run yet' : !wrong.length ? 'All is well' : wrong.length === 1 ? 'One needs a look' : `${wrong.length} need a look`;
  const h = 232 + Math.min(2, wrong.length) * 42;
  return (
    <View style={{ width: w, height: h, borderRadius: RADIUS, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: color.card, borderWidth: 1, borderColor: color.hairline }}>
      <Words>
        <Label>{t.name ?? t.title}</Label>
        <Large size={32}>{says}</Large>
      </Words>
      {wrong.slice(0, 2).map((x) => (
        <Press key={x.topic} scaleTo={0.985} onPress={open(x.topic)} accessibilityLabel={`${x.name}: ${x.why}`} style={{ paddingHorizontal: 14, paddingTop: 6 }}>
          <T v="callout" numberOfLines={1} c={color.text} style={{ fontWeight: '600' }}>
            {x.name}
          </T>
          <T v="caption" numberOfLines={1}>
            {x.why}
          </T>
        </Press>
      ))}
      <Shore
        w={w}
        size={Math.min(58, Math.floor((w - 16) / Math.max(1, swim.length)) - 4)}
        bots={swim.map((x) => ({ bot: x.bot, key: x.topic, label: `${x.bot.name}, ${x.name}` }))}
        onPress={(i) => open(swim[i]!.topic)()}
        over={(i) => {
          const c = colorsOf(swim[i]!.bot);
          return (
            <View pointerEvents="none" style={{ alignItems: 'center', gap: 4, marginBottom: 8 }}>
              {swim[i]!.runs.slice(-5).map((ok, k, all) => {
                const age = all.length - 1 - k;
                const size = 14 - age * 1.6;
                return <View key={k} style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 1.25, borderColor: ok ? c.line : color.error, backgroundColor: ok ? c.newest : mixed(color.error.slice(0, 7), color.card, 0.6), opacity: 1 - age * 0.1, transform: [{ translateX: age % 2 ? 3 : -3 }] }} />;
              })}
            </View>
          );
        }}
      />
    </View>
  );
}

function Next({ t, w }: { t: DashboardTileView; w: number }) {
  const [first, ...rest] = t.next ?? [];
  const more = rest.slice(0, 3);
  return (
    <View style={{ width: w, borderRadius: RADIUS, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: color.card, borderWidth: 1, borderColor: color.hairline }}>
      <Press scaleTo={0.99} disabled={!first} onPress={open(first?.topic)} accessibilityLabel={first ? `Next: ${first.name} at ${nextText(first.at) ?? ''}` : 'Nobody has a time to run'} style={{ height: ROW - 16 }}>
        <Words>
          <Label>{t.name ?? t.title}</Label>
          <Large size={34}>{first ? (nextText(first.at) ?? '') : '–'}</Large>
          <Text style={{ ...type.caption, color: color.text2 }}>{first?.name ?? 'Nobody has a time to run'}</Text>
        </Words>
        {first ? <Shore w={w} size={78} bots={[{ bot: first.bot, key: first.topic, label: first.name }]} h={30} /> : null}
      </Press>
      {more.length ? (
        <View style={{ paddingVertical: 6 }}>
          {more.map((x) => (
            <Press key={x.topic} scaleTo={0.985} onPress={open(x.topic)} accessibilityLabel={`${x.name} at ${nextText(x.at) ?? ''}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6, paddingHorizontal: 14 }}>
              <Creature bot={x.bot} size={28} still />
              <T v="callout" c={color.text} numberOfLines={1} style={{ flex: 1 }}>
                {x.name}
              </T>
              <T v="callout" style={{ fontVariant: ['tabular-nums'] }}>
                {nextText(x.at) ?? ''}
              </T>
            </Press>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Says({ t, w }: { t: DashboardTileView; w: number }) {
  return (
    <Card w={w} h={ROW} topic={t.topic} label={`${t.bot?.name ?? t.title}: ${t.text ?? ''}`}>
      {t.bot ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: 0, transform: [{ scaleX: 1 }] }} pointerEvents="none">
          <Shore w={w} size={84} h={30} bots={[{ bot: t.bot, key: 'it', label: t.bot.name }]} />
        </View>
      ) : null}
      <View pointerEvents="none" style={{ padding: 14, paddingRight: 104, gap: 3 }}>
        <Label>{t.bot?.name ?? t.title}</Label>
        <Text numberOfLines={3} style={{ fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: color.text }}>
          {(t.text ?? 'I haven’t run yet.').split('\n')[0]}
        </Text>
      </View>
    </Card>
  );
}

function Rank({ t, w }: { t: DashboardTileView; w: number }) {
  const c = colorsOf(t.bot);
  const parts = (t.parts ?? []).slice(0, 5);
  return (
    <Press scaleTo={0.985} onPress={open(t.topic)} accessibilityLabel={`${t.name ?? t.title}: ${parts.map((p) => `${p.label} ${p.value}`).join(', ')}`} style={{ width: w, borderRadius: RADIUS, borderCurve: 'continuous', backgroundColor: color.card, borderWidth: 1, borderColor: color.hairline, paddingBottom: 12 }}>
      <Words>
        <Label>{t.name ?? t.title}</Label>
      </Words>
      <View style={{ gap: 7, paddingHorizontal: 14, paddingTop: 9 }}>
        {parts.map((p, i) => (
          <View key={p.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1, height: 34, justifyContent: 'center' }}>
              <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: `${Math.max(4, p.share * 100)}%`, borderRadius: 11, backgroundColor: i ? c.behind : c.water }} />
              <T v="callout" c={color.text} numberOfLines={1} style={{ paddingHorizontal: 12, paddingRight: i ? 12 : 62 }}>
                {p.label}
              </T>
              {!i && t.bot ? (
                <View style={{ position: 'absolute', right: 6, bottom: 1 }}>
                  <Creature bot={t.bot} size={48} still />
                </View>
              ) : null}
            </View>
            <T v="callout" c={color.text} style={{ fontWeight: '700', minWidth: 34, textAlign: 'right', fontVariant: ['tabular-nums'] }}>
              {p.value}
            </T>
          </View>
        ))}
      </View>
    </Press>
  );
}

const R = 38;
function Share({ t, w }: { t: DashboardTileView; w: number }) {
  const parts = (t.parts ?? []).slice(0, 6);
  const colors = swatches(t.bot?.tint, scheme === 'dark');
  const round = 2 * Math.PI * R;
  let from = 0;
  return (
    <Press scaleTo={0.985} onPress={open(t.topic)} accessibilityLabel={`${t.name ?? t.title}: ${parts.map((p) => `${p.label} ${Math.round(p.share * 100)}%`).join(', ')}`} style={{ width: w, borderRadius: RADIUS, borderCurve: 'continuous', backgroundColor: color.card, borderWidth: 1, borderColor: color.hairline, paddingBottom: 14 }}>
      <Words>
        <Label>{t.name ?? t.title}</Label>
      </Words>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 16, paddingTop: 8 }}>
        <View style={{ width: 132, height: 132, alignItems: 'center', justifyContent: 'center' }}>
          <Svg width={132} height={132} viewBox="0 0 100 100" style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}>
            {parts.map((p, i) => {
              const at = from;
              from += p.share;
              return <Circle key={p.label} cx={50} cy={50} r={R} fill="none" stroke={colors[i % colors.length]} strokeWidth={15} strokeDasharray={[Math.max(1, (p.share - (parts.length > 1 ? 0.012 : 0)) * round), round]} strokeDashoffset={-at * round} />;
            })}
          </Svg>
          {t.bot ? <Creature bot={t.bot} size={58} still /> : null}
        </View>
        <View style={{ flex: 1, gap: 8 }}>
          {parts.map((p, i) => (
            <View key={p.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ width: 11, height: 11, borderRadius: 4, backgroundColor: colors[i % colors.length] }} />
              <T v="callout" numberOfLines={1} style={{ flex: 1 }}>
                {p.label}
              </T>
              <T v="callout" c={color.text} style={{ fontWeight: '700' }}>
                {Math.round(p.share * 100)}%
              </T>
            </View>
          ))}
        </View>
      </View>
    </Press>
  );
}

/** A widget as it is drawn here, and whether it takes a whole row; none: it is read, not looked at (Dashboard.tsx), or this phone doesn't know it. */
export function widgetOf(t: DashboardTileView, compare: CompareKey, w: number, half: number): { readonly full: boolean; readonly body: ReactNode } | undefined {
  const full = (body: ReactNode) => ({ full: true, body });
  const wide = (t.span ?? t.width) > 1 || t.tall;
  if (t.kind === 'number' && t.look !== 'goal') return { full: Boolean(wide), body: <NumberWidget t={t} compare={compare} w={wide ? w : half} /> };
  if (t.kind === 'chart' && t.chart?.series.length === 1 && t.chart.series[0]!.points.length > 1 && t.chart.kind !== 'bar') return full(<NumberWidget t={t} compare={compare} w={w} />);
  if ((t.kind === 'series' || t.kind === 'chart') && t.chart?.labels?.length && t.chart.kind === 'bar' && t.look !== 'days') return full(<Bars t={t} w={w} />);
  if (t.look === 'goal' && t.goal) return { full: Boolean(wide), body: <Goal t={t} w={wide ? w : half} /> };
  if (t.look === 'status' && t.pod) return full(<Status t={t} w={w} />);
  if (t.look === 'next' && t.next) return full(<Next t={t} w={w} />);
  if (t.look === 'says') return full(<Says t={t} w={w} />);
  if (t.look === 'rank' && t.parts?.length) return full(<Rank t={t} w={w} />);
  if (t.look === 'share' && t.parts?.length) return full(<Share t={t} w={w} />);
  if (t.look === 'days' && t.chart?.labels?.length) return full(<Bars t={t} w={w} />);
  return undefined;
}

