import { router, useLocalSearchParams } from 'expo-router';
import { openOnMac } from '../../lib/mac';
import { KeyboardLift } from '../../components/KeyboardLift';
import { Infinity as Always, CircleSlash, EyeOff, ListTodo, MessageSquare, Monitor, Workflow } from 'lucide-react-native';
import { useState } from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { chatHref, convHref } from '../../components/Conv';
import { answer, NeedButtons, NeedFace, plainOf, sendOwn, skipAllOf } from '../../components/Needs';
import { Sheet } from '../../components/Sheet';
import { Card, Hairline, Press, Row, T } from '../../components/ui';
import { useAllNeeds, useView, useComputerWords } from '../../lib/hooks';
import { calls } from '../../lib/link/calls';
import type { HomeView } from '../../lib/link/protocol';
import { store } from '../../lib/store';
import { color } from '../../lib/theme';
import { WhaleTail } from '../../components/WhaleTail';

/**
 * One needs-you item, read whole: the "•••" of a card. Approve and Decline on top; then the
 * advanced ones, one row each: Always, your own words, open what it holds up, open on the Mac.
 */
export default function Need() {
  const w = useComputerWords();
  const { id } = useLocalSearchParams<{ id: string }>();
  const home = useView<HomeView>('home');
  // Your Mac's and every computer's (BLG-810): answering goes back where it came from.
  const n = useAllNeeds(home?.data.needsYou).find((x) => x.id === decodeURIComponent(id ?? ''));
  // One of your computers' (its conversations open over its link; its plans and sentinels, and Open on Mac, are your Mac's).
  const on = n ? store.needOn(n.id) : undefined;
  const opens = n?.topic && (!on || n.topic.startsWith('conv:')) ? n.topic : undefined;
  const aboutTasks = opens === 'tasks' || opens?.startsWith('task:') === true;
  const [visible, setVisible] = useState(true);
  // What you type on this question: the words you gave before, until you change them (not ones with images: a new answer replaces them).
  const [typed, setTyped] = useState<{ readonly on: string; readonly text: string }>();
  const words = n && typed?.on === n.title ? typed.text : n && !n.images ? (n.given ?? '') : '';
  const setWords = (text: string) => n && setTyped({ on: n.title, text });
  const close = (then?: () => void) => {
    setVisible(false);
    setTimeout(() => {
      router.back();
      if (then) setTimeout(then, 60);
    }, 230);
  };
  const act = (tone: 'main' | 'danger' | 'plain') => {
    if (!n) return;
    answer(n, tone, true);
    close();
  };
  const always = n ? plainOf(n) : undefined;
  const skipAll = n ? skipAllOf(n) : undefined;
  return (
    <KeyboardLift>
      <Sheet visible={visible} onDismiss={() => close()} maxHeight={0.9}>
        {n ? (
          <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 12, gap: 18 }} keyboardShouldPersistTaps="handled">
            <NeedFace item={n} full onAnswered={() => close()} />
            <NeedButtons item={n} onAnswer={(t) => act(t)} />
            <Card style={{ marginHorizontal: -4 }}>
              {always ? <Row first Icon={Always} tone="peach" label={always.label} sub="Don't ask again for this" onPress={() => act('plain')} chevron={false} /> : null}
              {opens ? (
                <Row
                  first={!always}
                  Icon={aboutTasks ? ListTodo : opens.startsWith('plan:') ? Workflow : opens.startsWith('sentinel:') ? WhaleTail : MessageSquare}
                  tone="sky"
                  label={aboutTasks ? (opens === 'tasks' ? 'Open your tasks' : 'Open the task') : opens.startsWith('plan:') ? 'Open the plan' : opens.startsWith('sentinel:') ? 'Open the whale' : 'Open the conversation'}
                  onPress={() => {
                    const t = opens;
                    close(() => router.push(t === 'tasks' ? '/tasks' : t.startsWith('task:') ? `/task/${encodeURIComponent(t.slice(5))}` : t.startsWith('plan:') ? `/plan/${t.slice(5)}` : t.startsWith('sentinel:') ? `/sentinel/${encodeURIComponent(t.slice(9))}` : t.startsWith('chat:') ? chatHref(t) : (convHref(t, on) as never)));
                  }}
                />
              ) : null}
              {on ? null : <Row first={!always && !opens} Icon={Monitor} tone="plain" label={`Open on ${w.your}`} onPress={() => (void openOnMac(n.topic ? { topic: n.topic } : { need: n.id }), close())} chevron={false} />}
              {skipAll ? <Row Icon={CircleSlash} tone="plain" label={skipAll.label} sub="Your agent goes on with its best judgment" onPress={() => (void store.answer(n, calls.action(n, skipAll), `${skipAll.label} · ${n.title}`), close())} chevron={false} /> : null}
              <Row Icon={EyeOff} tone="plain" label="Dismiss" sub={`Off your lists, here and on ${w.your}, without answering`} onPress={() => (store.dismiss(n), close())} chevron={false} />
            </Card>
            {n.answer?.text ? (
              <View style={{ gap: 8 }}>
                <T v="eyebrow">{n.choices?.length ? 'Or in your words' : 'Your answer'}</T>
                <Card style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 14, paddingRight: 6, paddingVertical: 6 }}>
                  <TextInput value={words} onChangeText={setWords} placeholder="Type an answer" placeholderTextColor={color.text3} style={{ flex: 1, color: color.text, fontSize: 15.5, paddingVertical: 8, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }} />
                  <Press disabled={!words.trim()} onPress={() => sendOwn(n, words.trim()) && close()} style={{ height: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center', backgroundColor: words.trim() ? color.primary : color.sunken }}>
                    <T v="callout" c={words.trim() ? color.onPrimary : color.text3} style={{ fontWeight: '600' }}>
                      {n.answer.label ?? 'Send'}
                    </T>
                  </Press>
                </Card>
              </View>
            ) : null}
          </ScrollView>
        ) : (
          <View style={{ padding: 20 }}>
            <T v="callout">Already answered.</T>
            <Hairline />
          </View>
        )}
      </Sheet>
    </KeyboardLift>
  );
}
