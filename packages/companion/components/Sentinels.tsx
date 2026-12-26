import { router } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { Activity, Bell, Bot, Calendar, Check, CircleDot, CirclePause, Clock, Coins, Eye, FileText, Gauge, GitMerge, GitPullRequest, Globe, Network, Hand, Loader, type LucideIcon, MessageSquare, Minus, Play, RefreshCw, Shield, SquareTerminal, Tag, Terminal, TriangleAlert, Users, Wrench, X } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';
import Animated, { LinearTransition, FadeIn } from 'react-native-reanimated';
import { ago, useSupports, useView, useComputerWords } from '../lib/hooks';
import type { BotView, SentinelSummary, SentinelsView } from '../lib/link/protocol';
import { kv } from '../lib/kv';
import { color } from '../lib/theme';
import { convHref } from './Conv';
import { Creature } from './Creature';
import { Sea, Shore } from './Sea';
import { SentinelIdeas } from './SentinelIdeas';
import { Card, Hairline, IconBadge, Pill, Press, T, type Tone, toneBg, toneInk } from './ui';
import { toneInkOf } from './tile-parts';
import { nextText } from './when';
import { WhaleTail } from './WhaleTail';

/**
 * Sentinel on the phone (BLG-237, docs/sentinel.md §4): your watchers as the Mac's list shows them,
 * a row each (its icon in a pastel circle, its name, when it runs and its last run's headline, the
 * last run's state as a pill). Making and changing them stays on the Mac.
 */

/** A sentinel's icon by the name the Mac gives it; one the phone doesn't know is the shield. */
const ICONS: Record<string, LucideIcon> = { calendar: Calendar, wrench: Wrench, check: Check, globe: Globe, clock: Clock, hand: Hand, bell: Bell, shield: Shield, merge: GitMerge, pr: GitPullRequest, chat: MessageSquare, users: Users, terminal: Terminal, file: FileText, bot: Bot, alert: TriangleAlert, refresh: RefreshCw, tag: Tag, issue: CircleDot, pulse: Activity, coin: Coins, eye: Eye, claude: SquareTerminal, play: Play, gauge: Gauge, graph: Network };
export const sentinelIcon = (name: string): LucideIcon => ICONS[name] ?? WhaleTail;

/** A run's state as a pill: the Mac's words (RUN_STATE_INFO) in the phone's pastels. */
const RUN: Record<string, { label: string; tone: Tone; Icon: LucideIcon }> = {
  queued: { label: 'Queued', tone: 'plain', Icon: Clock },
  running: { label: 'Running', tone: 'peach', Icon: Loader },
  'needs-you': { label: 'Needs you', tone: 'butter', Icon: Hand },
  done: { label: 'Done', tone: 'mint', Icon: Check },
  skipped: { label: 'Skipped', tone: 'plain', Icon: Minus },
  failed: { label: 'Failed', tone: 'rose', Icon: X },
  stopped: { label: 'Stopped', tone: 'plain', Icon: CircleDot },
};
export const runStateOf = (state: string) => RUN[state] ?? { label: state, tone: 'plain' as Tone, Icon: CircleDot };

/** A step's kind as an icon (the page's "what it does"); Ask Claude gets Claude's mark, as the Avatar draws it. */
const STEP: Record<string, LucideIcon> = { claude: SquareTerminal, script: Terminal, notify: Bell, http: Globe, pr: GitPullRequest, merge: GitMerge, message: MessageSquare, friend: Users, trigger: Play, measure: Gauge };
export const stepIcon = (kind: string): LucideIcon => STEP[kind] ?? CircleDot;

/** When you last looked at your sentinels (kv): Home counts the runs that ended since. */
export const SENTINEL_SEEN = 'sentinel.seen';

export const sentinelHref = (id: string): string => `/sentinel/${encodeURIComponent(id)}`;

export { nextText } from './when';

/** The row's caption: "Every day at 7:00 · 3 commits landed", or that it's paused. */
export function sentinelCaption(s: SentinelSummary): string {
  if (s.paused) return s.pausedWhy ?? `Paused · ${s.sentence}`;
  return [s.sentence, s.last?.headline].filter(Boolean).join(' · ');
}

export function SentinelRow({ s, first }: { readonly s: SentinelSummary; readonly first?: boolean }) {
  if (s.bot) return <BotRow s={s} bot={s.bot} first={first} />;
  const Icon = sentinelIcon(s.icon);
  const st = s.last ? runStateOf(s.last.state) : undefined;
  const tone: Tone = s.paused ? 'plain' : s.pausedWhy ? 'rose' : 'sky';
  const when = s.last ? ago(s.last.at) : undefined;
  return (
    <View>
      {!first ? <Hairline style={{ marginLeft: 58 }} /> : null}
      <Press scaleTo={0.985} onPress={() => router.push(sentinelHref(s.id) as never)} accessibilityLabel={`${s.name}, ${sentinelCaption(s)}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 14, opacity: s.paused ? 0.75 : 1 }}>
        <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: toneBg(tone) }}>
          {s.paused ? <CirclePause color={toneInk(tone)} size={16} strokeWidth={1.9} /> : <Icon color={toneInk(tone)} size={16} strokeWidth={1.9} />}
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <T v="body" numberOfLines={1} style={{ fontWeight: '500' }}>
            {s.name}
          </T>
          <T v="caption" numberOfLines={2}>
            {sentinelCaption(s)}
            {when && !s.paused ? ` · ${when}` : ''}
            {s.runsOn ? ` · on ${s.runsOn}${s.sharedBy ? `, ${s.sharedBy}’s` : ''}` : ''}
          </T>
        </View>
        {s.paused ? <Pill label="Paused" /> : st ? <Pill label={st.label} tone={st.tone} /> : null}
      </Press>
    </View>
  );
}

/** 1.84: a sentinel as itself: its face, its name, what it does, and the last thing it said. A tap opens its chat; its page is one tap further. */
function BotRow({ s, bot, first }: { readonly s: SentinelSummary; readonly bot: BotView; readonly first?: boolean | undefined }) {
  const said = s.said && !s.said.you ? s.said.text : s.last?.headline;
  const at = s.said && !s.said.you ? s.said.at : s.last?.at;
  const line = s.pausedWhy ?? s.trouble ?? said ?? sentinelCaption(s);
  const when = bot.mood === 'working' ? 'Running' : s.paused ? 'Asleep' : s.nextAt ? `Next ${nextText(s.nextAt)}` : s.sentence;
  return (
    <View>
      {!first ? <Hairline style={{ marginLeft: 82 }} /> : null}
      <Press scaleTo={0.985} onPress={() => router.push((s.chat ? convHref(s.chat) : sentinelHref(s.id)) as never)} accessibilityLabel={`${bot.name}, ${s.name}. ${line}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12 }}>
        <Creature bot={bot} size={58} />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
            <T v="body" style={{ fontWeight: '700' }}>
              {bot.name}
            </T>
            <T v="caption" numberOfLines={1} style={{ flex: 1 }}>
              {s.name}
            </T>
            {s.unread ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color.info }} /> : null}
          </View>
          <T v="callout" c={s.pausedWhy || s.trouble ? toneInk('rose') : color.text2} numberOfLines={2}>
            {line}
          </T>
          <T v="caption" c={color.text3} numberOfLines={1}>
            {[at ? ago(at) : undefined, when, s.runsOn ? `on ${s.runsOn}${s.sharedBy ? `, ${s.sharedBy}’s` : ''}` : undefined].filter(Boolean).join(' · ')}
          </T>
        </View>
      </Press>
    </View>
  );
}

/** 1.84: one of them, in its own water: who it is, what it found, and its number with its history. A tap opens its chat; its name, its page. */
function BotCard({ s, bot, w }: { readonly s: SentinelSummary; readonly bot: BotView; readonly w: number }) {
  const said = s.said && !s.said.you ? s.said.text : s.last?.headline;
  const at = s.said && !s.said.you ? s.said.at : s.last?.at;
  const wrong = s.pausedWhy ?? s.trouble;
  const line = wrong ?? (bot.mood === 'working' ? 'At it now…' : said || sentinelCaption(s));
  const n = s.number;
  // With its history there is more to hold: the words over the water, not in it.
  const h = n ? 172 : 148;
  const when = [at ? ago(at) : undefined, bot.mood === 'working' ? 'running' : s.paused ? 'asleep' : s.nextAt ? `next ${nextText(s.nextAt)}` : undefined, s.friend ? `with ${s.friend.name}` : undefined, s.runsOn ? `on ${s.runsOn}${s.sharedBy ? `, ${s.sharedBy}’s` : ''}` : undefined].filter(Boolean).join(' · ');
  return (
    <Press scaleTo={0.985} onPress={() => router.push((s.chat ? convHref(s.chat) : sentinelHref(s.id)) as never)} accessibilityLabel={`${bot.name}, ${s.name}. ${line}${n ? `. ${n.label}: ${n.value}` : ''}`} style={{ width: w, height: h }}>
      <View style={{ width: w, height: h, borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: color.card, borderWidth: 1, borderColor: color.hairline }}>
        {n && n.trend.length > 1 ? <Sea points={n.trend} bot={bot} w={w} h={h} top={112} whale={64} /> : <Shore w={w} h={26} size={84} bots={[{ bot, key: s.id, label: bot.name }]} />}
        <View pointerEvents="none" style={{ paddingTop: 12, paddingHorizontal: 15, gap: 3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
            <T v="callout" c={color.text} style={{ fontWeight: '700' }}>
              {bot.name}
            </T>
            <T v="caption" numberOfLines={1} style={{ flex: 1 }}>
              {s.name}
            </T>
            {s.unread ? <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color.info }} /> : null}
          </View>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <Text numberOfLines={n ? 2 : 3} style={{ flex: 1, paddingRight: n ? 0 : 78, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: wrong ? toneInk('rose') : color.text }}>
              {line.split('\n')[0]}
            </Text>
            {n ? (
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ fontSize: 21, lineHeight: 25, fontWeight: '700', letterSpacing: -0.6, color: color.text, fontVariant: ['tabular-nums'] }}>{n.value}</Text>
                {n.change ? <Text style={{ fontSize: 12, fontWeight: '700', color: toneInkOf(n.tone), fontVariant: ['tabular-nums'] }}>{/\(([^)]*)\)$/.exec(n.change)?.[1] ?? n.change}</Text> : null}
              </View>
            ) : null}
          </View>
          <T v="caption" numberOfLines={1}>
            {when}
          </T>
        </View>
      </View>
    </Press>
  );
}

/** Everyone, each as itself: the ones that are awake first. One a computer from before 1.84 sends is a row, as it was. */
export function SentinelsList() {
  const w = useComputerWords();
  const on = useSupports('sentinel');
  const view = useView<SentinelsView>(on ? 'sentinels' : undefined);
  const [wide, setWide] = useState(0);
  if (!on) {
    return (
      <Card style={{ marginHorizontal: 16, padding: 18 }}>
        <T v="heading">Your pod needs a newer Beluga</T>
        <T v="callout" style={{ marginTop: 4 }}>
          Update Beluga on {w.your} to see your whales here.
        </T>
      </Card>
    );
  }
  if (!view) return <T v="callout" style={{ paddingHorizontal: 20 }}>Loading your whales…</T>;
  const list = view.data.sentinels;
  if (!list.length && view.data.enabled) return <SentinelIdeas chat={view.data.chat?.topic} />;
  if (!list.length) {
    return (
      <Card style={{ marginHorizontal: 16, padding: 18 }}>
        <T v="heading">Nobody here yet</T>
        <T v="callout" style={{ marginTop: 4 }}>
          {view.data.enabled ? `A whale does a job for you on its own, when you say or when something happens, and tells you what it found. Make one in Pod on ${w.your}.` : `Your pod runs in the Beluga app on ${w.your}.`}
        </T>
      </Card>
    );
  }
  const awake = list.filter((s) => !s.paused);
  const asleep = list.filter((s) => s.paused);
  const part = (title: string, items: readonly SentinelSummary[]) =>
    items.length ? (
      <Animated.View entering={FadeIn.duration(180)} layout={LinearTransition.duration(180)} style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 7, paddingHorizontal: 4 }}>
          <T v="heading">{title}</T>
          <T v="caption">{items.length}</T>
        </View>
        {items.map((s) => (s.bot ? wide ? <BotCard key={s.id} s={s} bot={s.bot} w={wide} /> : null : <Card key={s.id}><SentinelRow s={s} first /></Card>))}
      </Animated.View>
    ) : null;
  return (
    <View style={{ gap: 24, paddingHorizontal: 16 }} onLayout={(e) => setWide(Math.floor(e.nativeEvent.layout.width) - 32)}>
      {part('Awake', awake)}
      {part('Asleep', asleep)}
      <T v="caption" c={color.text3} style={{ textAlign: 'center', paddingHorizontal: 24 }}>
        New whales are made on {w.your}. What one does you can change here, in its chat.
      </T>
    </View>
  );
}

/** Without a last look, "since you looked" means the last 12 hours. */
const FIRST_LOOK_MS = 12 * 3_600_000;

/**
 * Home's Sentinel row (1.21): how many runs ended since you last opened Sentinel (and how many of
 * them failed), else how many watch and the next run. A tap opens the list. Nothing to show
 * without sentinels.
 */
export function SentinelHome() {
  const on = useSupports('sentinel');
  const view = useView<SentinelsView>(on ? 'sentinels' : undefined);
  const v = view?.data;
  if (!v?.sentinels.length) return null;
  const seen = kv.get<number>(SENTINEL_SEEN) ?? Date.now() - FIRST_LOOK_MS;
  const fresh = v.recent.filter((r) => r.at > seen && r.state !== 'skipped');
  const failed = fresh.filter((r) => r.state === 'failed').length;
  const watching = v.sentinels.filter((s) => !s.paused).length;
  const next = v.sentinels.flatMap((s) => (s.nextAt ? [s.nextAt] : [])).sort((a, b) => a - b)[0];
  const live = v.sentinels.some((s) => s.live);
  const caption = fresh.length
    ? `${fresh.length} ran since you looked${failed ? ` · ${failed} failed` : ''}`
    : [watching ? `${watching} watching` : 'All paused', live ? 'one running now' : next ? `next at ${nextText(next)}` : undefined].filter(Boolean).join(' · ');
  return (
    <Press scaleTo={0.985} onPress={() => router.push('/sentinels' as never)} accessibilityLabel={`Pod, ${caption}`} style={{ marginHorizontal: 16, marginTop: 28 }}>
      <Card style={{ padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <IconBadge Icon={WhaleTail} tone={failed ? 'rose' : 'sky'} />
        <View style={{ flex: 1 }}>
          <T v="heading" numberOfLines={1}>
            Pod
          </T>
          <T v="caption" numberOfLines={1}>
            {caption}
          </T>
        </View>
        {fresh.length ? <Pill label={String(fresh.length)} tone={failed ? 'rose' : 'mint'} /> : null}
        <ChevronRight color={color.text3} size={18} />
      </Card>
    </Press>
  );
}
