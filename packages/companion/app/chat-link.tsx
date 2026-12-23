import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';
import type { ChatResolveResult } from '../../../src/companion/calls';
import { type ChatRef, chatLinkAnswer, parseChatRef } from '../../../src/shared/chat-ref';
import { useLink, useComputerWords } from '../lib/hooks';
import type { Call } from '../lib/link/calls';
import { calls } from '../lib/link/calls';
import { store } from '../lib/store';
import { color } from '../lib/theme';

/** How long a link waits for your Mac before it says so. */
const WAIT_MS = 8000;

/**
 * Where a chat's link lands (app/+native-intent.tsx): it asks the Mac what the chat is now, then
 * opens /conv/<channel> in its place, where the Mac's phoneChannel reads it. A chat on another
 * computer or one that's gone says so and goes back. With chat links off, it just goes back.
 */
export default function ChatLink() {
  const w = useComputerWords();
  const { ref = '' } = useLocalSearchParams<{ ref: string }>();
  const { phase } = useLink();
  useEffect(() => {
    const target = refOf(ref);
    if (!target) return leave();
    if (phase !== 'open') {
      const timer = setTimeout(() => leave(`${w.Your} is away.`), WAIT_MS);
      return () => clearTimeout(timer);
    }
    if (!store.supports('chatLinks')) return leave();
    let alive = true;
    store.call<ChatResolveResult>(calls.resolveChat(`${target.owner}/${target.channel}`), { queue: false }).then(
      (chat) => {
        if (!alive) return;
        const answer = chatLinkAnswer(chat);
        if (answer.opens) router.replace(`/conv/${encodeURIComponent(target.channel)}`);
        else if (chat?.knock && store.supports('chatKnock')) askToKnock(`${target.owner}/${target.channel}`, chat.knock);
        else leave(answer.say);
      },
      () => alive && leave(`${w.Your} is away.`),
    );
    return () => {
      alive = false;
    };
  }, [phase, ref]);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: color.bg }}>
      <ActivityIndicator color={color.text2} />
    </View>
  );
}

/** The ref in the route: read as it came, or decoded when the router left it encoded. */
function refOf(text: string): ChatRef | undefined {
  try {
    return parseChatRef(text) ?? parseChatRef(decodeURIComponent(text));
  } catch {
    return undefined;
  }
}

/** A friend's chat that isn't shared with you: knock, or take back the knock they haven't answered. */
function askToKnock(ref: string, { name, waiting }: { readonly name: string; readonly waiting?: string | undefined }): void {
  const call = (what: Call, done: string): void => {
    store.call(what, { queue: false }).then(
      () => leave(done),
      (err: unknown) => leave(err instanceof Error ? err.message : 'That didn’t go through.'),
    );
  };
  if (waiting)
    Alert.alert(`Waiting for ${name} to let you in`, 'You get a notification when they answer.', [
      { text: 'Close', style: 'cancel', onPress: () => leave() },
      { text: 'Take Back', onPress: () => call(calls.cancelChatKnock(waiting), 'Taken back.') },
    ], { cancelable: false });
  else
    Alert.alert(`This chat is on ${name}’s computer`, `It isn’t shared with you. Knock to ask ${name} to let you in.`, [
      { text: 'Cancel', style: 'cancel', onPress: () => leave() },
      { text: 'Knock', onPress: () => call(calls.knockOnChat(ref), `You knocked. You hear when ${name} answers.`) },
    ], { cancelable: false });
}

function leave(say?: string): void {
  if (say) store.toast({ text: say, tone: 'info' });
  if (router.canGoBack()) router.back();
  else router.replace('/');
}
