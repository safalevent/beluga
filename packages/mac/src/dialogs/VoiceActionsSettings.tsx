import { useState } from 'react';
import { agentChoiceLabel, agentChoices, agentForChoice, choiceForAgent } from '@beluga/ui/agent-choice.js';
import { LOCAL_RUNTIME } from '@beluga/shared/local-endpoints.js';
import { TINYASR_KNOWS, VOICE_LANGUAGES } from '@beluga/shared/voice-models.js';
import { agentEntries } from '../chat/ModelPicker.js';
import { TextArea, TextInput } from '../components/FormSheet.js';
import { Icon } from '../components/Icon.js';
import { ShortcutField } from '../components/ShortcutField.js';
import { Button, cx } from '../components/ui.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { actionKeyId } from '../lib/shortcut-owners.js';
import { showUndo } from '../lib/undo.js';
import { useMachines } from '../machines/use-machines.js';
import { openShaper } from '../voicepill/shaper.js';
import { ACTION_STARTS, MAX_ACTIONS, NAME_MAX, newAction, PROMPT_MAX, type VoiceAction } from '../voicepill/voice-actions.js';
import { Group, Select } from './settings-controls.js';
import s from './voice-settings.module.css';

/**
 * Settings › Voice › Your own shortcuts (BLG-1836): talk with one of these, and what you said goes
 * through its prompt first (translated, tidied, made into an email), then where you're typing.
 */
export function VoiceActionsSettings() {
  const actions = usePrefs().voiceActions;
  const [open, setOpen] = useState<string | undefined>();
  const change = (id: string, patch: Partial<VoiceAction>): void => setPrefs({ voiceActions: actions.map((a) => (a.id === id ? { ...a, ...patch } : a)) });
  const add = (from?: (typeof ACTION_STARTS)[number]): void => {
    const a = newAction(crypto.randomUUID().slice(0, 8), from);
    setPrefs({ voiceActions: [...actions, a] });
    setOpen(a.id);
  };
  const remove = (a: VoiceAction): void => {
    const before = actions;
    setPrefs({ voiceActions: actions.filter((x) => x.id !== a.id) });
    showUndo(`Removed ${a.name || 'the shortcut'}`, () => setPrefs({ voiceActions: before }));
  };
  return (
    <Group title="Your own shortcuts">
      {actions.map((a) => (
        <Action key={a.id} a={a} open={open === a.id} onOpen={() => setOpen(open === a.id ? undefined : a.id)} onChange={(p) => change(a.id, p)} onRemove={() => remove(a)} />
      ))}
      {actions.length < MAX_ACTIONS ? (
        <div className={s.add}>
          <p>{actions.length ? 'Add another' : 'Speak with one of these, and a model changes your words before they’re pasted.'}</p>
          <div className={s.starts}>
            {ACTION_STARTS.map((from) => (
              <Button key={from.name} size="small" title={from.blurb} onClick={() => add(from)}>
                {from.name}
              </Button>
            ))}
            <Button size="small" icon="plus" onClick={() => add()}>
              Your Own
            </Button>
          </div>
        </div>
      ) : null}
    </Group>
  );
}

interface ActionProps {
  readonly a: VoiceAction;
  readonly open: boolean;
  readonly onOpen: () => void;
  readonly onChange: (patch: Partial<VoiceAction>) => void;
  readonly onRemove: () => void;
}

function Action({ a, open, onOpen, onChange, onRemove }: ActionProps) {
  const { home } = useBeluga();
  const runtimes = useApp((st) => st.runtimes);
  const models = useApp((st) => st.models);
  const machines = useMachines(home);
  const agent = { ...a.agent, label: '' } as Parameters<typeof choiceForAgent>[0];
  const model = agentChoiceLabel(agent, runtimes, models);
  const where = machines.find((m) => m.id === a.machine)?.name;
  const missing = !a.prompt.trim() ? 'Write its prompt to use it' : !a.shortcut ? 'Give it a shortcut to use it' : undefined;
  const pick = (v: string): void => {
    const next = agentForChoice(v, runtimes);
    if (next) onChange({ agent: { runtime: next.runtime, ...(next.model ? { model: next.model } : {}) } });
  };
  return (
    <div className={s.action}>
      <div className={s.actionHead}>
        <button type="button" className={s.actionName} aria-expanded={open} onClick={onOpen}>
          <Icon name="forward" size={10} {...(open ? { className: s.turned } : {})} />
          <span>
            <strong translate="no">{a.name || 'No name'}</strong>
            <small className={cx(missing && s.missing)}>{missing ?? `${model}${a.machine ? ` on ${where ?? 'another computer'}` : ''}`}</small>
          </span>
        </button>
        <ShortcutField id={actionKeyId(a.id)} label={a.name} value={a.shortcut} onChange={(shortcut) => onChange({ shortcut })} />
      </div>
      {open ? (
        <div className={s.editor}>
          <label className={s.line}>
            <span>Name</span>
            <TextInput value={a.name} maxLength={NAME_MAX} onChange={(name) => onChange({ name })} />
          </label>
          <label className={s.line}>
            <span>Prompt</span>
            <TextArea rows={4} value={a.prompt} maxLength={PROMPT_MAX} placeholder="What to do with what you said. “Translate it into German”, “Make it a polite reply”…" onChange={(prompt) => onChange({ prompt })} />
          </label>
          <div className={s.line}>
            <span>Model</span>
            <Select label="Model" value={choiceForAgent(agent)} onChange={pick} options={agentEntries(agentChoices(runtimes, models).filter((c) => c.runtime !== LOCAL_RUNTIME))} placeholder={model} />
            <small>Haiku is the fastest</small>
          </div>
          {machines.length || a.machine ? (
            <div className={s.line}>
              <span>Runs on</span>
              <Select
                label="Runs on"
                value={a.machine}
                onChange={(machine) => onChange({ machine })}
                options={[{ value: '', label: upFirst(thisComputer()) }, ...machines.map((m) => ({ value: m.id, label: m.name })), ...(a.machine && !where ? [{ value: a.machine, label: 'A computer that’s gone' }] : [])]}
              />
            </div>
          ) : null}
          <div className={s.line}>
            <span>You speak</span>
            <Select label="You speak" value={a.language} onChange={(language) => onChange({ language })} options={[{ value: '', label: 'As set above' }, ...VOICE_LANGUAGES.map((l) => ({ value: l.code, label: l.code === 'auto' ? 'Any language' : l.label }))]} />
            {a.language === 'auto' ? <small>{`TinyASR writes it down on ${thisComputer()}, in ${TINYASR_KNOWS}`}</small> : null}
          </div>
          <TryIt a={a} />
          <div className={s.editorFoot}>
            <Button size="small" variant="quiet" icon="trash" onClick={onRemove}>
              Remove
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

type Tried = { readonly kind: 'working' } | { readonly kind: 'done'; readonly text: string; readonly ms: number } | { readonly kind: 'failed'; readonly why: string };

/** Typed words through the prompt, to see what comes out before speaking. */
function TryIt({ a }: { readonly a: VoiceAction }) {
  const { home } = useBeluga();
  const [words, setWords] = useState('');
  const [tried, setTried] = useState<Tried | undefined>();
  const ready = Boolean(words.trim() && a.prompt.trim()) && tried?.kind !== 'working';
  const run = async (): Promise<void> => {
    if (!ready) return;
    setTried({ kind: 'working' });
    const began = performance.now();
    try {
      const text = await openShaper(a, () => Promise.resolve(home)).shape(words.trim());
      setTried({ kind: 'done', text, ms: performance.now() - began });
    } catch (e) {
      setTried({ kind: 'failed', why: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div className={s.line}>
      <span>Try it</span>
      <div className={s.try}>
        <div className={s.tryRow}>
          <TextInput value={words} onChange={setWords} placeholder="Type something you’d say" aria-label="Words to try it on" onKeyDown={(e) => e.key === 'Enter' && void run()} />
          <Button size="small" disabled={!ready} onClick={() => void run()}>
            {tried?.kind === 'working' ? 'Working…' : 'Try'}
          </Button>
        </div>
        {tried?.kind === 'done' ? (
          <p className={s.result}>
            <span translate="no">{tried.text}</span>
            <small>{`${(tried.ms / 1000).toFixed(1)} s, and sooner when you speak: the model opens as you begin`}</small>
          </p>
        ) : tried?.kind === 'failed' ? (
          <p className={cx(s.result, s.missing)}>{`Couldn’t do it: ${tried.why}`}</p>
        ) : null}
      </div>
    </div>
  );
}
