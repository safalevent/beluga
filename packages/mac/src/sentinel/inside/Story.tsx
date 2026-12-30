import { useState } from 'react';
import { type ScheduleTrigger, type Sentinel, type SentinelPatch, type Step, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { Icon } from '../../components/Icon.js';
import { useBeluga } from '../../lib/beluga.js';
import { CreatureFace } from '../bot/Creature.js';
import { STEP_ICON, TRIGGER_ICON } from '../sentinel-model.js';
import { useDraft } from '../use-draft.js';
import { useSentinelState } from '../use-sentinel.js';
import { aboutStep, changesFor, firstPerson } from './tell.js';
import s from './inside.module.css';

/**
 * What it does, as it would tell you: when it starts, then each thing it does, along one line of
 * water. While it runs, it is on the step it is at. An agent's step opens to what it is told, in
 * words you can change; anything else is changed by saying so, in its chat.
 */
export function Story({ item, save, onStep }: { item: Sentinel; save: (patch: SentinelPatch) => void; onStep: (stepId?: string) => void }) {
  const state = useSentinelState();
  const { ui } = useBeluga();
  const run = state.runs.findLast((r) => r.sentinelId === item.id && r.state === 'running');
  const at = run ? state.live[run.id]?.stepId : undefined;
  const say = (words: string): void => {
    ui.patch({ focus: 'chat', buffer: words, cursor: words.length, suggestHidden: true });
    document.dispatchEvent(new CustomEvent('beluga:focus-composer'));
  };
  return (
    <section className={s.block} aria-label="What I do">
      <h3 className={s.title}>What I do</h3>
      <ol className={s.story}>
        <li className={s.beat}>
          <button type="button" className={s.node} data-start="" aria-label="Change when I start" onClick={() => onStep()}>
            {item.trigger.kind === 'schedule' && item.trigger.every !== 'minutes' && item.trigger.every !== 'hours' && item.trigger.every !== 'cron' ? <Clock t={item.trigger} /> : <Icon name={TRIGGER_ICON[item.trigger.kind]} size={18} />}
          </button>
          <button type="button" className={s.words} onClick={() => onStep()}>
            <strong>{scheduleSentence(item.trigger, (id) => state.items.find((x) => x.id === id)?.name)}</strong>
          </button>
        </li>
        {item.steps.map((st) => (
          <Beat key={st.id} st={st} here={at === st.id} item={item} save={save} onStep={onStep} />
        ))}
      </ol>
      <div className={s.changes}>
        {changesFor(item).map((x) => (
          <button key={x} type="button" className={s.change} onClick={() => say(x)}>
            {x.endsWith(' ') ? `${x.trim().replace(/:$/, '')}…` : x}
          </button>
        ))}
      </div>
    </section>
  );
}

function Beat({ st, here, item, save, onStep }: { st: Step; here: boolean; item: Sentinel; save: (patch: SentinelPatch) => void; onStep: (stepId?: string) => void }) {
  const [open, setOpen] = useState(false);
  const about = aboutStep(st);
  const told = st.kind === 'claude';
  return (
    <li className={s.beat} data-here={here || undefined}>
      <span className={s.node} aria-hidden="true">
        {here ? <CreatureFace bot={botOf(item)} mood="working" size={38} /> : <Icon name={st.kind === 'claude' ? 'eye' : STEP_ICON[st.kind]} size={17} />}
      </span>
      <button type="button" className={s.words} aria-expanded={told ? open : undefined} onClick={() => (told ? setOpen(!open) : onStep(st.id))}>
        <strong>{firstPerson(st.name)}</strong>
        {about ? <span>{about}</span> : null}
      </button>
      {told && open ? <Told st={st} item={item} save={save} onMore={() => onStep(st.id)} /> : null}
    </li>
  );
}

/** What it is told, in words: changed here, saved as you type. */
function Told({ st, item, save, onMore }: { st: Extract<Step, { kind: 'claude' }>; item: Sentinel; save: (patch: SentinelPatch) => void; onMore: () => void }) {
  const draft = useDraft(st.prompt, (prompt) => prompt.trim() && save({ steps: item.steps.map((x) => (x.id === st.id ? { ...x, prompt } : x)) }));
  return (
    <div className={s.told}>
      <textarea value={draft.text} rows={3} aria-label={`What I’m told for “${st.name}”`} onChange={(e) => draft.change(e.target.value)} onBlur={draft.flush} />
      <button type="button" className={s.link} onClick={onMore}>
        Its model and the rest
      </button>
    </div>
  );
}

/** A small clock at the time it starts. */
function Clock({ t }: { t: ScheduleTrigger }) {
  const [h = 0, m = 0] = (t.at ?? '0:0').split(':').map(Number);
  const hand = (turn: number, long: number): string => {
    const a = (turn * 2 - 0.5) * Math.PI;
    return `M12 12L${(12 + Math.cos(a) * long).toFixed(2)} ${(12 + Math.sin(a) * long).toFixed(2)}`;
  };
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d={`${hand(((h % 12) + m / 60) / 12, 4.4)}${hand(m / 60, 6.4)}`} />
    </svg>
  );
}
