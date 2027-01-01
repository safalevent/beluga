import { router } from 'expo-router';
import { Bell, Clock, LogIn, Settings } from 'lucide-react-native';
import { type ReactNode, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PlanRow, ReviewRow, RowCard, RunningRow, StayOffer, UsageLine } from '../../components/HomeRows';
import { NeedsStack } from '../../components/Needs';
import { AwayBand, Screen, StatusShade, useScrolled } from '../../components/Screen';
import { UpdatePill, UpdateSheet } from '../../components/Update';
import { UsageSheet } from '../../components/Usage';
import { Card, IconBadge, Press, Section, StatusDot, T } from '../../components/ui';
import { useAllHomes, useAllNeeds, useComputers, useComputerWords, useLink, useUnreadNotices, useView } from '../../lib/hooks';
import { calls } from '../../lib/link/calls';
import type { HomeView, PlansView } from '../../lib/link/protocol';
import { store } from '../../lib/store';
import { color, TAB_BAR_H } from '../../lib/theme';

/**
 * Home answers three things, in this order: what needs you, what's running, which tasks
 * to review. Nothing else lives here: the bell has what finished, the dock asks,
 * and your allowance is one quiet line at the end.
 */
export default function Home() {
  const w = useComputerWords();
  const insets = useSafeAreaInsets();
  const { scrolled, onScroll } = useScrolled();
  const [usageOpen, setUsageOpen] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const link = useLink();
  const home = useView<HomeView>('home');
  const plans = useView<PlansView>('plans');
  const h = home?.data;
  const needs = useAllNeeds(h?.needsYou);
  // Your other computers' running work and waiting messages beside your Mac's (BLG-1432).
  const elsewhere = useAllHomes(h?.waiting);
  const unread = useUnreadNotices(h?.unread);
  const names = new Map(useComputers().map((c) => [c.computer.id, c.computer.name]));
  const runningPlans = plans?.data.plans.filter((p) => p.state === 'running') ?? [];
  // What waits for you is at the top already: here, only what's at work.
  const atWork = (h?.running ?? []).filter((c) => c.status === 'working' && !c.needsYou);
  const there = elsewhere.running.filter((r) => r.c.status === 'working' && !r.c.needsYou);
  const working = atWork.length + there.length;
  const linked = link.phase === 'open';
  const state = linked ? undefined : link.phase === 'asleep' ? 'Asleep' : link.phase === 'dialing' ? 'Linking' : 'Away';
  const headline = needs.length ? `${needs.length} ${needs.length === 1 ? 'thing needs' : 'things need'} you` : working ? `${working} ${working === 1 ? 'agent' : 'agents'} working` : 'All quiet';

  return (
    <Screen>
      <StatusShade scrolled={scrolled} />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: TAB_BAR_H + insets.bottom + 24 }} showsVerticalScrollIndicator={false}>
        <View style={{ paddingHorizontal: 20 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View accessible accessibilityLabel={`${h?.mac.name ?? w.Your}, ${state ?? 'Linked'}`} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <StatusDot c={linked ? color.ok : link.phase === 'dialing' ? color.warn : color.text3} />
              <T v="callout" numberOfLines={1} style={{ flexShrink: 1, fontWeight: '500' }}>
                {[h?.mac.name ?? link.mac?.name ?? link.pairing?.macName ?? w.Your, state].filter(Boolean).join(' · ')}
              </T>
            </View>
            <HeadButton label={unread ? `Notifications, ${unread} new` : 'Notifications'} count={unread} onPress={() => router.push('/inbox')}>
              <Bell color={color.text} size={20} />
            </HeadButton>
            <HeadButton label="Settings" onPress={() => router.push('/settings')}>
              <Settings color={color.text} size={20} />
            </HeadButton>
          </View>
          <T v="hero" style={{ marginTop: 14 }}>
            {h ? headline : `Reaching ${w.your}…`}
          </T>
          <UpdatePill onPress={() => setUpdateOpen(true)} />
          <AwayBand at={home?.at} />
        </View>

        {!h ? null : (
          <>
            {h.account && !h.account.signedIn ? <SignedOut mac={h.mac.name} /> : null}
            {needs.length ? (
              <View style={{ marginTop: 18 }}>
                <NeedsStack items={needs} />
              </View>
            ) : null}
            <StayOffer busy={working > 0} />

            {elsewhere.waiting.length ? (
              <Section title="Waiting to send">
                <View style={{ gap: 10 }}>
                  {elsewhere.waiting.map((m) => (
                    <Card key={m.id} style={{ marginHorizontal: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <IconBadge Icon={Clock} tone="plain" />
                      <View style={{ flex: 1 }}>
                        <T v="heading" numberOfLines={2}>
                          {m.text}
                        </T>
                        <T v="caption" numberOfLines={2}>{m.on ? `Waiting on ${names.get(m.on) ?? 'that computer'} for ${m.computer} · sends when it’s back` : `Waiting for ${m.computer} · sends when it’s back`}</T>
                      </View>
                      <Press onPress={() => void store.call(calls.cancelWaiting(m.id), { queue: false, ...(m.on ? { on: m.on } : {}) }).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }))} accessibilityRole="button" accessibilityLabel={`Cancel: ${m.text}`} hitSlop={8} style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9, backgroundColor: color.sunken }}>
                        <T v="caption" style={{ fontWeight: '600' }}>
                          Cancel
                        </T>
                      </Press>
                    </Card>
                  ))}
                </View>
              </Section>
            ) : null}

            {atWork.length || there.length || runningPlans.length ? (
              <Section title="Running">
                <RowCard>{[...runningPlans.map((p) => <PlanRow key={p.id} p={p} />), ...atWork.map((c) => <RunningRow key={c.topic} c={c} />), ...there.map((r) => <RunningRow key={`${r.on.id}|${r.c.topic}`} c={r.c} on={r.on} />)]}</RowCard>
              </Section>
            ) : null}

            {h.review?.count ? (
              <Section title="To review">
                <RowCard>{[<ReviewRow key="review" review={h.review} />]}</RowCard>
              </Section>
            ) : null}

            <UsageLine usage={h.usage} onOpen={() => setUsageOpen(true)} />
          </>
        )}
      </ScrollView>
      <UsageSheet usage={h?.usage ?? []} visible={usageOpen} onClose={() => setUsageOpen(false)} />
      <UpdateSheet visible={updateOpen} onClose={() => setUpdateOpen(false)} />
    </Screen>
  );
}

/** A round button at the top, with how many are new on it. */
function HeadButton({ label, count, onPress, children }: { readonly label: string; readonly count?: number; readonly onPress: () => void; readonly children: ReactNode }) {
  return (
    <Press onPress={onPress} accessibilityLabel={label} hitSlop={6} style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: color.sunken }}>
      {children}
      {count ? (
        <View style={{ position: 'absolute', top: -2, right: -2, minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: color.info, borderWidth: 2, borderColor: color.bg }}>
          <T v="caption" c={color.bg} style={{ fontSize: 10, lineHeight: 12, fontWeight: '800' }}>
            {count > 9 ? '9+' : count}
          </T>
        </View>
      ) : null}
    </Press>
  );
}

/** 1.69 (BLG-1352): your Mac is signed out of your account: nothing of it runs there until you sign in on the Mac. */
function SignedOut({ mac }: { readonly mac: string }) {
  return (
    <Card style={{ marginHorizontal: 16, marginTop: 18, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <IconBadge Icon={LogIn} tone="plain" />
      <View style={{ flex: 1 }}>
        <T v="heading">{`${mac} is signed out`}</T>
        <T v="caption" style={{ marginTop: 2 }}>
          Your friends, chats and devices are kept there. Sign in on your computer, in Settings › Account.
        </T>
      </View>
    </Card>
  );
}
