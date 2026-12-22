import { router, useLocalSearchParams } from 'expo-router';
import { Factory as FactoryIcon, Hourglass } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { asBelugaLink, kindOfCode } from '../../../src/shared/codes';
import { APPROVAL_POLL_MS, type PhoneJoined, waitingFor } from '../../../src/shared/factory-join';
import { convHref } from '../components/Conv';
import { factoryComputer } from '../components/Factory';
import { Header, Screen } from '../components/Screen';
import { Button, Card, IconBadge, T } from '../components/ui';
import { calls } from '../lib/link/calls';
import { store } from '../lib/store';
import { color } from '../lib/theme';

/**
 * Join a Factory on the phone (BLG-1682), the same steps as the Mac's sheet (BLG-1665), through your
 * Mac: the invite (a link or its code, typed, pasted or opened), the wait while an admin lets you in
 * (it joins again by itself), what you can use there and which account runs your work, then Start
 * Something There: your first message, in a new chat on the factory. Signing in there stays on the Mac.
 */

type JoinAnswer = { readonly ok: true; readonly factory: PhoneJoined } | { readonly ok: false; readonly error: string };

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

const field = { color: color.text, fontSize: 17, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, backgroundColor: color.card, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) };

export default function Join() {
  const params = useLocalSearchParams<{ code?: string }>();
  const [typed, setTyped] = useState(params.code ?? '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [waiting, setWaiting] = useState<string>();
  const [joined, setJoined] = useState<PhoneJoined>();
  const [first, setFirst] = useState('');

  const ask = (quiet: boolean): void => {
    const kind = kindOfCode(typed).kind;
    if (kind !== 'factory' && kind !== 'either') return setSaid('That isn’t a factory’s invite. It is a link a teammate sent, or 12 letters and digits.');
    if (!quiet) setBusy(true);
    setSaid(undefined);
    store.call<JoinAnswer>(calls.factoryJoin(asBelugaLink(typed.trim())), { queue: false }).then(
      (a) => {
        setBusy(false);
        if (!a) return;
        if (a.ok) return (setWaiting(undefined), setJoined(a.factory));
        const wait = waitingFor(a.error);
        if (wait) return setWaiting(wait.name);
        setWaiting(undefined);
        setSaid(a.error);
      },
      (err: unknown) => {
        setBusy(false);
        if (!quiet) setSaid(words(err));
      },
    );
  };
  // Waiting for an admin: ask again now and then, so it goes on by itself once they let you in.
  const asking = useRef(ask);
  asking.current = ask;
  useEffect(() => {
    if (!waiting || joined) return undefined;
    const timer = setInterval(() => asking.current(true), APPROVAL_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, joined]);

  const start = (): void => {
    if (!joined || !first.trim()) return;
    setBusy(true);
    setSaid(undefined);
    store.call<{ topic: string }>(calls.factoryStartChat(joined.id, first.trim()), { queue: false }).then(
      (r) => {
        setBusy(false);
        if (r) router.replace(convHref(`conv:${r.topic}`, factoryComputer(joined)) as never);
      },
      (err: unknown) => {
        setBusy(false);
        setSaid(words(err));
      },
    );
  };

  return (
    <Screen>
      <Header back title="Join a Factory" subtitle="A computer your team works on together" />
      <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
        {joined ? (
          <>
            <Card style={{ padding: 16, gap: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <IconBadge Icon={FactoryIcon} tone="lavender" size={40} />
                <T v="heading">You’re in {joined.name}</T>
              </View>
              <T v="eyebrow">What you can use there</T>
              <T v="body" c={color.text2}>
                {joined.models.length ? joined.models.join(' · ') : `${joined.name} has no models of its own yet: your own sign-in runs your work there.`}
              </T>
              <T v="body" c={color.text2}>
                {joined.account}
              </T>
              {!joined.ready ? (
                <T v="caption" c={color.text3}>
                  Sign in there from Beluga on your computer: the factory’s page › Accounts.
                </T>
              ) : null}
            </Card>
            <T v="eyebrow">Start something on {joined.name}</T>
            <TextInput value={first} onChangeText={setFirst} multiline placeholder="Run the tests and tell me what fails" placeholderTextColor={color.text3} style={[field, { minHeight: 92, textAlignVertical: 'top' }]} />
            <Button label={busy ? 'Starting…' : `Start on ${joined.name}`} disabled={busy || !first.trim() || !joined.online} onPress={start} />
          </>
        ) : waiting ? (
          <Card style={{ padding: 16, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconBadge Icon={Hourglass} tone="butter" size={40} />
              <T v="heading">Waiting for an admin of {waiting}</T>
            </View>
            <T v="body" c={color.text2}>
              You asked to join. An admin there lets you in, and this goes on by itself then. You can leave: join again with the same invite later.
            </T>
          </Card>
        ) : (
          <>
            <T v="body" c={color.text2}>
              Paste the link a teammate sent, or type its code. Your computer joins for you.
            </T>
            <TextInput value={typed} onChangeText={setTyped} autoCapitalize="characters" autoCorrect={false} placeholder="beluga://factory#… or BUIL-DBOX-2468" placeholderTextColor={color.text3} style={field} onSubmitEditing={() => ask(false)} />
            <Button label={busy ? 'Joining…' : 'Join'} disabled={busy || !typed.trim()} onPress={() => ask(false)} />
          </>
        )}
        {said ? (
          <T v="body" c={color.text2} accessibilityRole="alert">
            {said}
          </T>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
