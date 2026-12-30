import { router, useLocalSearchParams } from 'expo-router';
import { ChevronDown, ChevronRight, CirclePause, FileText, Lightbulb, MessageSquare, Monitor, Play, Power, TriangleAlert } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ends } from '../../components/Ends';
import { NeedsStack } from '../../components/Needs';
import { GraphCard } from '../../components/render/Graph';
import { parseGraph } from '../../lib/render';
import { Options } from '../../components/Options';
import { Header, Screen, useScrolled } from '../../components/Screen';
import { nextText, runStateOf, sentinelIcon, stepIcon } from '../../components/Sentinels';
import { Avatar, Button, Card, Hairline, haptic, IconBadge, More, Pill, Press, T, toneBg, toneInk } from '../../components/ui';
import { ago, useSupports, useView, useVisibleNeeds, useComputerWords } from '../../lib/hooks';
import { calls } from '../../lib/link/calls';
import type { BotView, SentinelPageView, SentinelRunView, Topic } from '../../lib/link/protocol';
import { openOnMac } from '../../lib/mac';
import { store } from '../../lib/store';
import { color } from '../../lib/theme';
import { KeptData } from '../../components/KeptData';
import { convHref } from '../../components/Conv';
import { Tiles } from '../../components/Dashboard';
import { Shore } from '../../components/Sea';

/** "2 min 12 s", "48 s". */
const took = (r: SentinelRunView): string | undefined => {
  if (r.endedAt === undefined) return undefined;
  const s = Math.max(0, Math.round((r.endedAt - r.startedAt) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
};

/** A report shown here as text (no ref to open in the reader): code blocks folded, as Claude's answers are. */
const words = (md: string): string => md.replace(/```[\s\S]*?(```|$)/g, '(code)').trim();

/**
 * One sentinel (BLG-237): when it runs, what it does (its steps by name), its run waiting for your
 * Merge, and its last 30 runs, live. Run Now is the one button; Pause / Turn On are under •••. A
 * run's report opens in the reader, or (a Mac that keeps it in memory only) unfolds here as text.
 */
/** It, in its water, with what it found last; and what you do with it: talk, or have it run. */
function Hero({ s, bot, running, onRun, onWake }: { s: SentinelPageView; bot: BotView; running: boolean; onRun: () => void; onWake: () => void }) {
  const [w, setW] = useState(0);
  const said = s.said && !s.said.you ? s.said : s.last ? { text: s.last.headline, at: s.last.at } : undefined;
  const mine = !s.sharedBy || Boolean(s.unlocked);
  const when = s.live ? 'At it now' : s.paused ? 'Asleep: nothing runs until you wake it' : s.nextAt ? `${s.sentence} · next at ${nextText(s.nextAt)}` : s.sentence;
  return (
    <View style={{ paddingHorizontal: 16, gap: 12 }}>
      <View onLayout={(e) => setW(Math.floor(e.nativeEvent.layout.width))} style={{ height: 236, borderRadius: 24, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: color.card, borderWidth: 1, borderColor: color.hairline }}>
        {w ? <Shore w={w} h={44} size={150} bots={[{ bot, key: s.id, label: bot.name }]} /> : null}
        <View pointerEvents="none" style={{ padding: 16, gap: 4 }}>
          <T v="callout" c={color.text} style={{ fontWeight: '600' }}>
            {s.name}
          </T>
          <T v="caption" numberOfLines={2}>
            {[when, s.runsOn ? `${s.sharedBy ? `shared by ${s.sharedBy}, ` : ''}on ${s.runsOn}` : undefined].filter(Boolean).join(' · ')}
          </T>
          {said ? (
            <Text numberOfLines={3} style={{ marginTop: 6, fontSize: 19, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: color.text }}>
              {said.text.split('\n')[0]}
            </Text>
          ) : null}
        </View>
      </View>
      {s.friend ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 }}>
          <Avatar name={s.friend.name} size={28} />
          <T v="caption" style={{ flex: 1 }}>
            {s.friend.where}
          </T>
        </View>
      ) : null}
      {s.elsewhere?.length ? (
        <T v="caption" style={{ paddingHorizontal: 4 }}>
          {s.elsewhere.join(' · ')}
        </T>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {s.chat ? (
          <View style={{ flex: 1 }}>
            <Button label="Talk" Icon={MessageSquare} onPress={() => router.push(convHref(s.chat!) as never)} />
          </View>
        ) : null}
        {!mine ? null : s.paused ? (
          <View style={{ flex: 1 }}>
            <Button label="Wake Up" Icon={Power} quiet={Boolean(s.chat)} onPress={onWake} />
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            <Button label={running ? 'Starting…' : 'Run Now'} Icon={Play} quiet={Boolean(s.chat)} disabled={running || s.live} onPress={onRun} />
          </View>
        )}
      </View>
    </View>
  );
}

export default function SentinelPage() {
  const w = useComputerWords();
  const { scrolled, onScroll } = useScrolled();
  const { id } = useLocalSearchParams<{ id: string }>();
  const sid = decodeURIComponent(id ?? '');
  const topic = `sentinel:${sid}` as Topic;
  const on = useSupports('sentinel');
  const view = useView<SentinelPageView>(on ? topic : undefined);
  const s = view?.data;
  const insets = useSafeAreaInsets();
  const needs = useVisibleNeeds(s?.needsYou);
  const [menu, setMenu] = useState(false);
  const [running, setRunning] = useState(false);
  const [open, setOpen] = useState<string | undefined>();
  const [reports, setReports] = useState<Record<string, string | null>>({});
  const Icon = s ? sentinelIcon(s.icon) : undefined;
  const last = s?.last ? runStateOf(s.last.state) : undefined;
  // Its workflow (a Mac before 1.25 sends none: the steps show as pills).
  const graph = useMemo(() => {
    const parsed = s?.graph ? parseGraph(s.graph) : undefined;
    return parsed?.ok ? parsed.graph : undefined;
  }, [s?.graph]);

  const runNow = async () => {
    if (!s || running) return;
    haptic.commit();
    setRunning(true);
    await store.call(calls.sentinelRun(s.id, s.name), { queue: false }).then(
      () => store.toast({ text: `${s.name} is running`, tone: 'ok' }),
      (e: Error) => store.toast({ text: e.message, tone: 'error' }),
    );
    setRunning(false);
  };
  const pause = (paused: boolean) => {
    if (!s) return;
    void store.call(calls.sentinelPause(s.id, paused, s.name)).then(
      () => store.toast({ text: paused ? `${s.name} is paused` : `${s.name} is on`, tone: 'ok' }),
      (e: Error) => store.toast({ text: e.message, tone: 'error' }),
    );
  };
  const whatCanYouDo = () => {
    if (!s?.chat) return;
    void store.call(calls.send(s.chat, 'What can you do for me?')).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
    router.push(convHref(s.chat) as never);
  };
  const openRun = (r: SentinelRunView) => {
    // Going now: its Claude's conversation, to watch it work (BLG-330).
    if (r.chat && /^(queued|running)$/.test(r.state)) {
      router.push(`/conv/${encodeURIComponent(r.chat)}`);
      return;
    }
    if (r.report) {
      router.push({ pathname: '/reader', params: { ref: r.report.ref, name: r.report.name } });
      return;
    }
    if (open === r.id) return setOpen(undefined);
    setOpen(r.id);
    if (reports[r.id] !== undefined) return;
    void store.call<{ report?: string }>(calls.sentinelRunGet(r.id), { queue: false }).then(
      (d) => setReports((m) => ({ ...m, [r.id]: d?.report ? words(d.report) : null })),
      (e: Error) => (setReports((m) => ({ ...m, [r.id]: null })), store.toast({ text: e.message, tone: 'error' })),
    );
  };

  return (
    <Screen>
      <Header
        scrolled={scrolled}
        back
        eyebrow={s ? (s.bot ? 'Pod' : (s.project ?? w.Your)) : 'Pod'}
        title={s?.bot?.name ?? s?.name ?? 'Pod'}
        {...(s?.bot ? {} : { subtitle: s?.sentence })}
        at={view?.at}
        lead={s?.bot ? undefined : Icon ? <IconBadge Icon={s?.paused ? CirclePause : Icon} tone={s?.paused ? 'plain' : 'sky'} size={32} /> : undefined}
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {s?.paused ? <Pill label={s.bot ? 'Asleep' : 'Paused'} /> : null}
            <More onPress={() => setMenu(true)} label="Whale options" />
          </View>
        }
      />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingTop: 6, paddingBottom: insets.bottom + 40, gap: 14 }}>
        {!s ? (
          <T v="callout" style={{ textAlign: 'center', marginTop: 40, paddingHorizontal: 24 }}>
            {on ? 'Opening the whale…' : `Update Beluga on ${w.your} to see your whales here.`}
          </T>
        ) : (
          <Animated.View entering={FadeIn.duration(220)} style={{ gap: 14 }}>
            {s.bot ? <Hero s={s} bot={s.bot} running={running} onRun={() => void runNow()} onWake={() => pause(false)} /> : null}
            {s.pausedWhy ? (
              <Card tone="rose" style={{ marginHorizontal: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <CirclePause color={toneInk('rose')} size={18} />
                <T v="callout" c={toneInk('rose')} style={{ flex: 1 }}>
                  {s.pausedWhy}. Turn it on again from •••.
                </T>
              </Card>
            ) : s.trouble ? (
              <Card tone="rose" style={{ marginHorizontal: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <TriangleAlert color={toneInk('rose')} size={18} />
                <T v="callout" c={toneInk('rose')} style={{ flex: 1 }}>
                  {s.trouble}
                </T>
              </Card>
            ) : null}

            {s.bot ? null : <View style={{ paddingHorizontal: 16, gap: 8 }}>
              {s.sharedBy && !s.unlocked ? null : <Button label={running ? 'Starting…' : 'Run Now'} Icon={Play} disabled={running || s.live} onPress={() => void runNow()} />}
              <T v="caption" style={{ textAlign: 'center' }}>
                {s.runsOn ? `${s.sharedBy ? `Shared by ${s.sharedBy}, on` : 'On'} ${s.runsOn} · ` : ''}
                {s.live ? 'A run is going now' : s.paused ? 'Paused: it runs only when you press Run' : s.nextAt ? `Next at ${nextText(s.nextAt)}` : last && s.last ? `Last ran ${ago(s.last.at)} ago` : 'It hasn’t run yet'}
              </T>
            </View>}

            {needs.length ? (
              <View style={{ gap: 8 }}>
                <T v="eyebrow" style={{ paddingHorizontal: 20 }}>
                  Waiting for you
                </T>
                <NeedsStack items={needs} />
              </View>
            ) : null}

            {s.ends?.length ? (
              <View style={{ paddingHorizontal: 16, gap: 10 }}>
                <T v="heading">Loose ends</T>
                <Ends ends={s.ends} />
              </View>
            ) : null}
            {s.tiles?.length ? (
              <View style={{ gap: 10, marginTop: 4 }}>
                <T v="heading" style={{ paddingHorizontal: 20 }}>
                  What I keep
                </T>
                <Tiles tiles={s.tiles} compare="previous" />
              </View>
            ) : null}

            {s.steps.length ? (
              <View style={{ gap: 8 }}>
                <T v="eyebrow" style={{ paddingHorizontal: 20 }}>
                  What it does
                </T>
                {graph ? (
                  // 1.25 (BLG-352): its workflow, as the Mac's Steps › Graph draws it.
                  <View style={{ paddingHorizontal: 16 }}>
                    <GraphCard graph={graph} />
                  </View>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16 }}>
                    {s.steps.map((st, i) => (
                      <Pill key={i} label={st.name} Icon={stepIcon(st.kind)} tone={st.kind === 'claude' ? 'peach' : 'plain'} />
                    ))}
                  </View>
                )}
              </View>
            ) : null}

            <View style={{ gap: 8 }}>
              <T v="eyebrow" style={{ paddingHorizontal: 20 }}>
                Runs
              </T>
              <Card style={{ marginHorizontal: 16 }}>
                {!s.runs.length ? (
                  <T v="callout" style={{ padding: 16 }}>
                    No runs yet.
                  </T>
                ) : null}
                {s.runs.map((r, i) => {
                  const st = runStateOf(r.state);
                  const shown = open === r.id;
                  const text = reports[r.id];
                  const canOpen = !r.state.match(/^(queued|running)$/) || Boolean(r.chat);
                  return (
                    <Animated.View key={r.id} entering={FadeIn.duration(200)} layout={LinearTransition.duration(180)}>
                      {i ? <Hairline style={{ marginLeft: 58 }} /> : null}
                      <Press scaleTo={0.985} disabled={!canOpen} onPress={() => openRun(r)} accessibilityLabel={`${st.label}: ${r.headline || 'a run'}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 14 }}>
                        <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: toneBg(st.tone) }}>
                          <st.Icon color={toneInk(st.tone)} size={16} strokeWidth={1.9} />
                        </View>
                        <View style={{ flex: 1, gap: 2 }}>
                          <T v="body" numberOfLines={2} style={{ fontWeight: '500' }}>
                            {r.headline || (r.step ? r.step : st.label)}
                          </T>
                          <T v="caption" numberOfLines={2}>
                            {[r.step && r.headline ? r.step : undefined, `by ${r.by}`, r.on ? `on ${r.on}` : r.ranBy ? `on ${r.ranBy}’s computer` : undefined, ago(r.endedAt ?? r.startedAt), took(r), r.pr ? `PR #${r.pr.number}` : undefined, r.why].filter(Boolean).join('  ·  ')}
                          </T>
                        </View>
                        {r.report ? <FileText color={color.text3} size={17} /> : canOpen ? shown ? <ChevronDown color={color.text3} size={18} /> : <ChevronRight color={color.text3} size={18} /> : null}
                      </Press>
                      {shown ? (
                        <View style={{ paddingHorizontal: 14, paddingBottom: 14, paddingLeft: 58 }}>
                          {text === undefined ? (
                            <ActivityIndicator color={color.text3} style={{ alignSelf: 'flex-start' }} />
                          ) : (
                            <T v="callout" c={text ? color.text : color.text2} selectable>
                              {text || 'This run left no report.'}
                            </T>
                          )}
                          {r.chat ? (
                            <Press onPress={() => router.push(`/conv/${encodeURIComponent(r.chat!)}`)} accessibilityLabel="The agent’s session" style={{ marginTop: 10, alignSelf: 'flex-start' }}>
                              <T v="callout" c={color.info} style={{ fontWeight: '600' }}>
                                The agent’s session
                              </T>
                            </Press>
                          ) : null}
                        </View>
                      ) : null}
                    </Animated.View>
                  );
                })}
              </Card>
            </View>

            <KeptData sentinelId={s.id} at={s.runs[0]?.endedAt} />
          </Animated.View>
        )}
      </ScrollView>
      <Options
        visible={menu}
        onClose={() => setMenu(false)}
        title={s?.name}
        options={[
          { Icon: MessageSquare, label: 'Open Its Chat', sub: s?.bot ? `Tell ${s.bot.name} anything` : undefined, tone: 'sky', hidden: !s?.chat, onPress: () => s?.chat && router.push(convHref(s.chat) as never) },
          { Icon: Lightbulb, label: 'What Can You Do?', sub: s?.bot ? `Ask ${s.bot.name} for ideas that fit you` : undefined, tone: 'butter', hidden: !s?.chat || !s.bot || Boolean(s.sharedBy && !s.unlocked), onPress: whatCanYouDo },
          { Icon: Power, label: 'Turn On', sub: s?.sentence, tone: 'mint', hidden: !s?.paused || Boolean(s.sharedBy && !s.unlocked), onPress: () => pause(false) },
          { Icon: CirclePause, label: 'Pause', sub: 'Nothing runs until you turn it on', tone: 'butter', hidden: !s || s.paused || Boolean(s.sharedBy && !s.unlocked), onPress: () => pause(true) },
          { Icon: Monitor, label: `Open on ${w.your}`, sub: 'Its steps, properties and history', tone: 'plain', onPress: () => void openOnMac({ topic }) },
        ]}
      />
    </Screen>
  );
}
