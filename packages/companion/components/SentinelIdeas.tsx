import { router } from 'expo-router';
import { Activity, Bot, Gauge, GitMerge, GitPullRequest, type LucideIcon, RefreshCw, Sparkles, TriangleAlert, Wrench } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { WHALE_IDEAS, type WhaleIdea, ideasAt } from '../../../src/shared/whale-ideas';
import { calls } from '../lib/link/calls';
import type { Topic } from '../lib/link/protocol';
import { store } from '../lib/store';
import { color, radius } from '../lib/theme';
import { convHref } from './Conv';
import { Button, Card, IconBadge, T, type Tone, toneBg, toneInk } from './ui';

/**
 * What a whale can do, when nobody is here yet (BLG-334): a few ideas drawn as scenes to swipe
 * through, then the others by name. A tap on a name shows how it is said. Set This Up asks the
 * Sentinel chat in those words. The ideas are the computer's own (src/shared/whale-ideas.ts).
 */

interface Scene {
  /** The idea it draws. */
  readonly id: string;
  readonly Icon: LucideIcon;
  readonly tone: Tone;
  readonly scene: () => React.ReactNode;
}

const Mini = ({ label, value, change }: { label: string; value: string; change: string }) => (
  <View style={{ flex: 1, padding: 10, borderRadius: radius.s, backgroundColor: color.card, gap: 2 }}>
    <T v="caption" numberOfLines={1}>
      {label}
    </T>
    <T v="heading" numberOfLines={1}>
      {value}
    </T>
    <T v="caption" c={toneInk('mint')} numberOfLines={1}>
      {change}
    </T>
  </View>
);

const Step = ({ Icon, tone, title }: { Icon: LucideIcon; tone: Tone; title: string }) => (
  <View style={{ flex: 1, alignItems: 'center', gap: 6, padding: 10, borderRadius: radius.s, backgroundColor: toneBg(tone) }}>
    <Icon color={toneInk(tone)} size={16} strokeWidth={1.9} />
    <T v="caption" c={color.text} numberOfLines={2} style={{ textAlign: 'center', fontWeight: '600' }}>
      {title}
    </T>
  </View>
);

const SCENES: readonly Scene[] = [
  {
    id: 'site',
    Icon: Activity,
    tone: 'rose',
    scene: () => (
      <View style={{ gap: 8 }}>
        <T v="caption" style={{ textAlign: 'center' }}>
          3:12 at night · example.com stopped answering
        </T>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Step Icon={Activity} tone="rose" title="Spotted it" />
          <Step Icon={Bot} tone="peach" title="Told you" />
          <Step Icon={Activity} tone="mint" title="Back at 3:20" />
        </View>
      </View>
    ),
  },
  {
    id: 'revenue',
    Icon: Gauge,
    tone: 'sky',
    scene: () => (
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Mini label="Revenue" value="$3,412" change="+7.3%" />
        <Mini label="This week" value="$19,870" change="+4.1%" />
      </View>
    ),
  },
  {
    id: 'tests',
    Icon: Wrench,
    tone: 'peach',
    scene: () => (
      <View style={{ flexDirection: 'row', gap: 6 }}>
        <Step Icon={TriangleAlert} tone="rose" title="Tests failed" />
        <Step Icon={Wrench} tone="peach" title="The agent fixed it" />
        <Step Icon={GitMerge} tone="mint" title="Ready to merge" />
      </View>
    ),
  },
  {
    id: 'reviews',
    Icon: GitPullRequest,
    tone: 'mint',
    scene: () => (
      <View style={{ padding: 10, borderRadius: radius.m, borderTopLeftRadius: 4, backgroundColor: toneBg('peach') }}>
        <T v="caption" c={color.text}>
          Looks good. One thing: a retried webhook can refund twice. Check line 48.
        </T>
      </View>
    ),
  },
];

const SHOWN = SCENES.flatMap((scene) => {
  const idea = WHALE_IDEAS.find((x) => x.id === scene.id);
  return idea ? [{ ...scene, idea }] : [];
});
const OTHERS = WHALE_IDEAS.filter((x) => !SCENES.some((s) => s.id === x.id));

const SUGGEST = 'I’m new to this. Look at my projects and what they use, and suggest three watchers that would help me, each in one plain line. Set them up, with a board for their numbers, when I say yes.';

export function SentinelIdeas({ chat }: { chat?: Topic | undefined }) {
  const { width } = useWindowDimensions();
  const page = width - 32;
  const [at, setAt] = useState(0);
  const [turn, setTurn] = useState(0);
  const [picked, setPicked] = useState<WhaleIdea>();
  const ask = (text: string): void => {
    if (!chat) return;
    void store.call(calls.send(chat, text)).then(() => router.push(convHref(chat) as never));
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ paddingHorizontal: 20, gap: 4 }}>
        <T v="title">Let your agent keep an eye on things</T>
        <T v="callout">Say what you want; nothing runs until you turn it on.</T>
      </View>
      <ScrollView
        horizontal
        pagingEnabled={false}
        snapToInterval={page + 10}
        decelerationRate="fast"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 16, gap: 10 }}
        onScroll={(e) => setAt(Math.round(e.nativeEvent.contentOffset.x / (page + 10)))}
        scrollEventThrottle={32}
        accessibilityLabel="What your pod can do"
      >
        {SHOWN.map((x) => (
          <Card key={x.id} style={{ width: page, padding: 16, gap: 14 }}>
            <View style={{ minHeight: 86, justifyContent: 'center', padding: 12, borderRadius: radius.m, backgroundColor: color.sunken }}>{x.scene()}</View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <IconBadge Icon={x.Icon} tone={x.tone} size={30} />
              <T v="body" c={color.text} style={{ flex: 1, fontWeight: '600' }} numberOfLines={3}>
                {x.idea.say}
              </T>
            </View>
            {chat ? <Button label="Set This Up" onPress={() => ask(x.idea.say)} /> : null}
          </Card>
        ))}
      </ScrollView>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6 }} accessibilityElementsHidden>
        {SHOWN.map((x, i) => (
          <Animated.View key={x.id} entering={FadeIn} style={{ width: i === at ? 22 : 8, height: 6, borderRadius: 3, backgroundColor: i === at ? color.text3 : color.hairline }} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, paddingHorizontal: 16 }} accessibilityLabel="More ideas">
        {ideasAt(OTHERS, turn).map((x) => (
          <Pressable
            key={x.id}
            onPress={() => setPicked(picked?.id === x.id ? undefined : x)}
            accessibilityRole="button"
            accessibilityState={{ selected: picked?.id === x.id }}
            style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 22, backgroundColor: picked?.id === x.id ? toneBg('sky') : color.card }}
          >
            <T v="callout" c={color.text}>
              {x.label}
            </T>
          </Pressable>
        ))}
      </View>
      {picked ? (
        <Card style={{ marginHorizontal: 16, padding: 16, gap: 12 }}>
          <T v="body" c={color.text}>
            {picked.say}
          </T>
          {chat ? <Button label="Set This Up" onPress={() => ask(picked.say)} /> : null}
        </Card>
      ) : null}
      <View style={{ paddingHorizontal: 16 }}>
        <Button quiet Icon={RefreshCw} label="More Ideas" onPress={() => (setPicked(undefined), setTurn((t) => t + 1))} />
      </View>
      {chat ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Button quiet Icon={Sparkles} label="Suggest Some for Me" onPress={() => ask(SUGGEST)} />
        </View>
      ) : null}
    </View>
  );
}
