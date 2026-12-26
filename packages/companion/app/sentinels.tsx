import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AskEveryone, DashboardChips } from '../components/Dashboard';
import { NeedsStack } from '../components/Needs';
import { Header, Screen, useScrolled } from '../components/Screen';
import { nextText, SENTINEL_SEEN, SentinelsList } from '../components/Sentinels';
import { T } from '../components/ui';
import { useAllNeeds, useSupports, useView } from '../lib/hooks';
import { kv } from '../lib/kv';
import type { HomeView, SentinelsView } from '../lib/link/protocol';

/**
 * Your pod (BLG-237, BLG-1829): who needs you with the answers to tap, everyone at once in one chat,
 * the dashboards a tap away, and then each whale in its own water with what it found.
 */
export default function Sentinels() {
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const on = useSupports('sentinel');
  const pod = useView<SentinelsView>(on ? 'sentinels' : undefined)?.data.sentinels ?? [];
  const needs = useAllNeeds(useView<HomeView>('home')?.data.needsYou).filter((n) => n.topic?.startsWith('sentinel:') || n.topic?.startsWith('conv:sentinel-chat:'));
  const awake = pod.filter((s) => !s.paused);
  const next = awake.flatMap((s) => (s.nextAt ? [s.nextAt] : [])).sort((a, b) => a - b)[0];
  useFocusEffect(
    useCallback(() => {
      kv.set(SENTINEL_SEEN, Date.now());
    }, []),
  );
  return (
    <Screen>
      <Header scrolled={scrolled} back title="Pod" {...(pod.length ? { subtitle: `${awake.length} awake${next ? ` · next at ${nextText(next)}` : ''}` } : {})} />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingTop: 6, paddingBottom: insets.bottom + 40 }}>
        <View style={{ gap: 20 }}>
          <DashboardChips />
          {needs.length ? (
            <View style={{ gap: 10 }}>
              <T v="heading" style={{ paddingHorizontal: 20 }}>
                Needs you
              </T>
              <NeedsStack items={needs} />
            </View>
          ) : null}
          <AskEveryone />
          <SentinelsList />
        </View>
      </ScrollView>
    </Screen>
  );
}
