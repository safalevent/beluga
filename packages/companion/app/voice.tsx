import { AudioLines, Check, Download, Languages, Laptop, Smartphone, Trash2 } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Options, type Option } from '../components/Options';
import { Header, Screen, useScrolled } from '../components/Screen';
import { Card, haptic, Pill, Row, T, type Tone } from '../components/ui';
import { useLink, useSupports, useComputerWords } from '../lib/hooks';
import { calls } from '../lib/link/calls';
import type { VoiceMacView } from '../lib/link/protocol';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import { macWhisper, phoneLocale, setVoiceSetting, voiceChoice, voiceSetting } from '../lib/voice';
import { getSpeechModel, removeSpeechModel, speechModelReady } from '../lib/tinyasr/files';
import { claudeVoiceLanguage } from '../../../src/shared/claude-voice';
import { computerModel, suggestVoice, TINYASR_BYTES, TINYASR_KNOWS, VOICE_LANGUAGES, VOICE_MODELS, VOICE_PRESETS, type VoicePresetId, type VoiceSetting, voiceKnows, voiceSize } from '../../../src/shared/voice-models';

/**
 * Settings › Voice (BLG-142): how the Ask sheet's microphone writes down what you say. Presets
 * first, the one Beluga suggests for this phone and Mac marked (and chosen until you pick another);
 * the language; and TinyASR on the phone and on the computer (get it now, or take it off the phone).
 */
const PRESET_LOOK: Record<VoicePresetId, { Icon: typeof Check; tone: Tone }> = {
  claude: { Icon: AudioLines, tone: 'butter' },
  phone: { Icon: Smartphone, tone: 'mint' },
  mac: { Icon: Laptop, tone: 'sky' },
};

/** Why Claude can't write it down there (src/agent/claude-voice.ts). */
const CLAUDE_CANT: Readonly<Record<string, string>> = {
  signed_out: 'Claude Code isn’t signed in there',
  not_subscription: 'Needs a claude.ai sign-in there, not an API key',
  old: 'Claude Code is too old there',
  missing: 'Claude Code isn’t there',
  failed: 'Claude Code couldn’t listen a moment ago',
  computer: 'Only on a Mac for now', // computer-wording: mac
};

export default function Voice() {
  const w = useComputerWords();
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const link = useLink();
  const macVoice = useSupports('voice');
  const [set, setSet] = useState<VoiceSetting>(voiceSetting());
  const [langSheet, setLangSheet] = useState(false);
  const [mac, setMac] = useState<VoiceMacView | undefined>();
  const [getting, setGetting] = useState<number | undefined>();
  const [, redraw] = useState(0);

  // Claude on the computer: it's new enough, and didn't say it can't.
  const claudeNew = useSupports('claudeVoice');
  const claudeWhy = !claudeNew ? `Needs Beluga on ${w.your} to be updated` : mac?.claude?.available === false ? (CLAUDE_CANT[mac.claude.why ?? ''] ?? `Claude Code can’t listen on ${w.your} now`) : undefined;
  const claudeLanguage = claudeVoiceLanguage(set.language, phoneLocale());
  const suggested = suggestVoice({ macVoice, macClaude: claudeNew && !claudeWhy, locale: phoneLocale(), language: set.language });
  const choice = voiceChoice(set);
  const save = (next: VoiceSetting) => {
    haptic.tap();
    setSet(next);
    setVoiceSetting(next);
    // A Mac model starts coming now, so the first time you speak it's there.
    const c = voiceChoice(next);
    if (c.where === 'mac' && !c.claude && macVoice && link.phase === 'open') void store.call<VoiceMacView>(calls.voicePrepare(computerModel(c.language, macWhisper())), { queue: false }).then(setMac, () => {});
  };

  // The Mac's models, and how far one coming is (every 2 s while one comes).
  const coming = mac?.models.some((m) => m.progress !== undefined) ?? false;
  useEffect(() => {
    if (!macVoice || link.phase !== 'open') return;
    let alive = true;
    const look = () => void store.call<VoiceMacView>(calls.voice(), { queue: false }).then((v) => alive && v && setMac(v), () => {});
    look();
    const t = coming ? setInterval(look, 2000) : undefined;
    return () => {
      alive = false;
      if (t) clearInterval(t);
    };
  }, [macVoice, link.phase, coming]);

  const getHere = () => {
    haptic.tap();
    setGetting(0);
    void getSpeechModel(setGetting)
      .then(
        () => store.toast({ text: 'TinyASR is on this phone', tone: 'ok' }),
        (e: unknown) => store.toast({ text: e instanceof Error ? e.message : 'Couldn’t get it', tone: 'warn' }),
      )
      .finally(() => setGetting(undefined));
  };
  const removeHere = () => {
    haptic.warn();
    removeSpeechModel();
    redraw((n) => n + 1);
  };
  const here = speechModelReady();

  const language = VOICE_LANGUAGES.find((l) => l.code === set.language)?.label ?? set.language;
  const languageOptions: Option[] = VOICE_LANGUAGES.map((l) => ({ Icon: l.code === set.language ? Check : Languages, label: l.label, tone: l.code === set.language ? 'mint' : 'plain', onPress: () => save({ ...set, language: l.code }) }));
  const selected: VoicePresetId = set.preset === 'suggested' ? suggested : set.preset;

  return (
    <Screen>
      <Header scrolled={scrolled} back title="Voice" />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 40, gap: 20 }}>
        <Animated.View entering={FadeIn.duration(300)} style={{ gap: 8 }}>
          <T v="caption" c={color.text3} style={{ paddingHorizontal: 6 }}>
            The microphone in Ask writes down what you say, here or on {w.your}. Your words go into the field to read over before you send.
          </T>
          <Card>
            {VOICE_PRESETS.map((p, i) => {
              const claude = p.id === 'claude';
              const off = p.where === 'mac' && !macVoice;
              const knows = claude ? Boolean(claudeLanguage) : (p.where === 'mac' && macWhisper()) || voiceKnows('tinyasr', set.language);
              const on = selected === p.id;
              return (
                <Row
                  key={p.id}
                  first={i === 0}
                  Icon={PRESET_LOOK[p.id].Icon}
                  tone={off ? 'plain' : PRESET_LOOK[p.id].tone}
                  label={p.label}
                  sub={off ? `Needs Beluga on ${w.your} to be updated` : claude && claudeWhy ? claudeWhy : !knows ? `Doesn’t know ${language}: only ${TINYASR_KNOWS}` : p.sub}
                  right={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      {p.id === suggested ? <Pill label="Suggested" tone="mint" /> : null}
                      {on ? <Check color={color.primary} size={20} strokeWidth={2} /> : null}
                    </View>
                  }
                  // The suggested one follows the suggestion (it may change with your Mac or language).
                  onPress={off ? undefined : () => save({ preset: p.id === suggested ? 'suggested' : p.id, language: set.language })}
                  chevron={false}
                />
              );
            })}
          </Card>
          <T v="caption" c={color.text3} style={{ paddingHorizontal: 6 }}>
            {selected === 'claude' && !claudeWhy ? `Claude Code writes it down on ${w.your} while you speak, as it does there. The sound goes to Anthropic. If it can’t, ${VOICE_MODELS[choice.model].label} writes it down on ${w.your}.` : selected === 'phone' ? 'It stays on this phone, and works offline.' : `TinyASR on ${w.your} writes it down, and this phone downloads nothing. Away from ${w.your}, the phone writes it down itself.`}
          </T>
        </Animated.View>

        <Card>
          <Row first Icon={Languages} tone="butter" label="Language" sub={choice.claude && !claudeWhy ? `Claude writes down one language at a time: ${VOICE_LANGUAGES.find((l) => l.code === choice.claude)?.label ?? choice.claude} now` : set.language === 'auto' ? 'It tells which you speak' : 'Only this one: a little more exact'} right={<T v="callout">{language}</T>} onPress={() => setLangSheet(true)} />
        </Card>

        <View style={{ gap: 8 }}>
          <T v="eyebrow" style={{ paddingHorizontal: 6 }}>
            On this phone
          </T>
          <Card>
            <Row
              first
              Icon={here ? Trash2 : Download}
              tone={here ? 'rose' : 'sky'}
              label="TinyASR"
              sub={getting !== undefined ? `Getting it · ${Math.round(getting * 100)}%` : here ? `${voiceSize(TINYASR_BYTES)} here · tap to take it off` : `${voiceSize(TINYASR_BYTES)} · tap to get it now`}
              onPress={getting !== undefined ? undefined : here ? removeHere : getHere}
              chevron={false}
            />
          </Card>
        </View>

        {macVoice ? (
          <View style={{ gap: 8 }}>
            <T v="eyebrow" style={{ paddingHorizontal: 6 }}>
              On {w.your}
            </T>
            <Card>
              {link.phase !== 'open' ? (
                <Row first Icon={Laptop} tone="plain" label={`${w.Your} is away`} sub="Its models show when it’s linked" chevron={false} />
              ) : (
                !mac ? (
                <Row first Icon={Laptop} tone="plain" label={`Looking at ${w.your}…`} chevron={false} />
              ) : (
                mac.models.map((m, i) => (
                  <Row
                    key={m.model}
                    first={i === 0}
                    Icon={m.ready ? Check : Download}
                    tone={m.ready ? 'mint' : 'sky'}
                    label={VOICE_MODELS[m.model].label}
                    sub={m.ready ? `${voiceSize(m.bytes)} on ${w.your}` : m.progress !== undefined ? `Getting it on ${w.your} · ${Math.round(m.progress * 100)}%` : (m.error ?? `${voiceSize(m.bytes)} · tap to get it on ${w.your} now`)}
                    onPress={m.ready || m.progress !== undefined ? undefined : () => (haptic.tap(), void store.call<VoiceMacView>(calls.voicePrepare(m.model), { queue: false }).then(setMac, () => {}))}
                    chevron={false}
                  />
                ))
              ))}
            </Card>
          </View>
        ) : null}
      </ScrollView>
      <Options visible={langSheet} onClose={() => setLangSheet(false)} title="The language you speak" options={languageOptions} />
    </Screen>
  );
}
