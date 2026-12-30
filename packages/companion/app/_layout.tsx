import { router, Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as NavigationBar from 'expo-navigation-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { LucideProvider } from 'lucide-react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Toasts } from '../components/Screen';
import { SpeechEngine } from '../components/SpeechEngine';
import { useScheme } from '../lib/appearance';
import { startSaved } from '../lib/saved';
import { removeOldModels } from '../lib/tinyasr/files';
import { watchNotices } from '../lib/notifications';
import { store } from '../lib/store';
import { topicHref } from '../lib/where';
import { startUpdates } from '../lib/update';
import { startWidgets } from '../lib/widgets';
// Loaded at once: sends that waited while your Mac was away go when it answers, whatever is on screen.
import '../lib/sends';
import { allowTurning } from '../lib/fullscreen';
import { color, stroke } from '../lib/theme';

/**
 * How a screen comes in and goes back. Android slides from the right; iOS uses its own push, and
 * a swipe from anywhere on the screen goes back (as iOS 26 does by itself), putting the keyboard away.
 */
const stack = () => ({
  headerShown: false,
  contentStyle: { backgroundColor: color.bg },
  gestureEnabled: true,
  ...(Platform.OS === 'ios' ? { animation: 'default' as const, fullScreenGestureEnabled: true, keyboardHandlingEnabled: true } : { animation: 'slide_from_right' as const }),
});

const page = { animation: 'slide_from_bottom' as const, ...(Platform.OS === 'ios' ? { presentation: 'fullScreenModal' as const } : {}) };

/** The app: one store (lib/store.ts), a stack of screens over the tabs, toasts on top. */
export default function Root() {
  const scheme = useScheme();
  useEffect(() => {
    // The cache holds nothing a new launch uses; saved files are checked when the link opens.
    startSaved();
    // What speaking used before TinyASR.
    removeOldModels();
    // The Home-screen widgets (Android) get your boards' tiles once the store knows its Mac.
    void store.boot().then(startWidgets);
    // Upright everywhere; only data full screen turns (lib/fullscreen.ts).
    allowTurning(false);
    // The phone app keeps itself up to date (Android, lib/update.ts).
    startUpdates();
    // A notification opens what it's about (what needs you: its own sheet, to answer), or its button answers it.
    let off = (): void => undefined;
    let gone = false;
    void store.boot().then(() => {
      if (gone) return;
      off = watchNotices({
        open: ({ topic, need }) => {
          const href = need ? `/need/${encodeURIComponent(need)}` : topicHref(topic);
          if (href) setTimeout(() => router.push(href as never), 0);
        },
        answer: (need, call) => store.answerNotice(need, call),
      });
    });
    return () => {
      gone = true;
      off();
    };
  }, []);
  // A new theme remounts the screens (every color is read afresh); come back to where you were.
  const pathname = usePathname();
  const where = useRef({ path: pathname, scheme });
  useEffect(() => {
    const was = where.current;
    if (was.scheme !== scheme && was.path && was.path !== '/') setTimeout(() => router.push(was.path as never), 0);
    where.current = { path: pathname, scheme };
  }, [scheme]);
  useEffect(() => {
    where.current.path = pathname;
  }, [pathname]);
  // The window behind the app and Android's navigation bar follow the theme too.
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(color.bg).catch(() => {});
    if (Platform.OS === 'android') NavigationBar.setStyle(scheme === 'dark' ? 'dark' : 'light');
  }, [scheme]);
  return (
    <GestureHandlerRootView key={scheme} style={{ flex: 1, backgroundColor: color.bg }}>
      <SafeAreaProvider>
        {/* Every icon one line weight (lib/theme.ts `stroke`) unless it says otherwise. */}
        <LucideProvider strokeWidth={stroke}>
        <KeyboardProvider>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        {/* A new theme fades in over the old background: no flash. */}
        <Animated.View entering={FadeIn.duration(240)} style={{ flex: 1, ...(Platform.OS === 'web' ? { maxWidth: 520, width: '100%', alignSelf: 'center' } : {}) }}>
          <Stack screenOptions={stack()}>
            <Stack.Screen name="index" options={{ animation: 'none', gestureEnabled: false }} />
            <Stack.Screen name="pair" options={{ animation: 'fade', gestureEnabled: false }} />
            <Stack.Screen name="(tabs)" options={{ animation: 'fade', gestureEnabled: false }} />
            {/* Content that moves sideways (a terminal, code, the inbox's rows you swipe): back is the edge swipe only, so a swipe moves the content. */}
            <Stack.Screen name="terminal" options={{ fullScreenGestureEnabled: false }} />
            <Stack.Screen name="source" options={{ fullScreenGestureEnabled: false }} />
            <Stack.Screen name="inbox" options={{ fullScreenGestureEnabled: false }} />
            <Stack.Screen name="sentinel/[id]" options={{ fullScreenGestureEnabled: false }} />
            <Stack.Screen name="ask" options={{ presentation: 'transparentModal', animation: 'none', contentStyle: { backgroundColor: 'transparent' } }} />
            <Stack.Screen name="viewer" options={{ presentation: 'transparentModal', animation: 'none', contentStyle: { backgroundColor: 'transparent' } }} />
            <Stack.Screen name="need/[id]" options={{ presentation: 'transparentModal', animation: 'none', contentStyle: { backgroundColor: 'transparent' } }} />
            {/* Opened from the viewer too, which is a modal: iOS then shows a pushed page as a lowered card, so there it is full screen. */}
            <Stack.Screen name="reader" options={page} />
            <Stack.Screen name="document" options={page} />
            <Stack.Screen name="data" options={{ animation: 'fade_from_bottom' }} />
          </Stack>
          <Toasts />
          <SpeechEngine />
        </Animated.View>
        </KeyboardProvider>
        </LucideProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
