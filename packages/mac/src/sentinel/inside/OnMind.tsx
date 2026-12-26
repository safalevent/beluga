import { useState } from 'react';
import { type Initiative, type MetricUnit, type Moment, type Sentinel, type SentinelPatch, type Thinks, type Thought } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { formatMetric } from '@beluga/core/sentinel/metrics.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Select } from '../../components/Select.js';
import { IconButton } from '../../components/ui.js';
import { CreatureFace } from '../bot/Creature.js';
import { HowIThought } from '../bot/How.js';
import { useStepModels, withModel } from '../StepModels.js';
import { useSentinelActions, useSentinelState } from '../use-sentinel.js';
import f from './inside.module.css';
import s from './mind.module.css';

const PACES: ReadonlyArray<{ readonly value: Thinks; readonly label: string }> = [
  { value: 'off', label: 'Never' },
  { value: 'calm', label: 'Now and then' },
  { value: 'free', label: 'Whenever it matters' },
];
const PACE_SAYS: Readonly<Record<Thinks, string>> = {
  off: 'I do my job, and nothing in between.',
  calm: 'Three times a day at most. I look at how things are, and come to you only when it is worth it.',
  free: 'Up to twelve times a day, whenever I have a reason. Each one is a short turn of your plan.',
};
const WAYS: ReadonlyArray<{ readonly value: Initiative; readonly label: string }> = [
  { value: 'tell', label: 'Tell you' },
  { value: 'suggest', label: 'Ask you what to do' },
  { value: 'act', label: 'Get going' },
];
const DID: Readonly<Partial<Record<Thought['did'], { readonly icon: IconName; readonly label: string }>>> = {
  tell: { icon: 'chat', label: 'I told you' },
  ask: { icon: 'hand', label: 'I asked you' },
  run: { icon: 'play', label: 'I did my job' },
  mend: { icon: 'wrench', label: 'I mended myself' },
};
const SHOWN = 3;

/** What is on its mind: when it thinks next and why, what it thought lately, how often it may, and what may come of it. */
export function OnMind({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const a = useSentinelActions();
  const state = useSentinelState();
  const me = botOf(item);
  const pace = me.thinks ?? 'off';
  const mind = state.chats?.chats.find((c) => c.sentinelId === item.id)?.mind;
  const thinking = state.thinking?.[item.id] !== undefined;
  const ahead = [...(mind?.moments ?? [])].sort((x, y) => (x.at ?? Number.MAX_SAFE_INTEGER) - (y.at ?? Number.MAX_SAFE_INTEGER));
  const thoughts = [...(mind?.thoughts ?? [])].reverse();
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string>();
  const { entries, valueOf, choiceOf } = useStepModels(item);
  const picks = new Set(item.steps.flatMap((x) => (x.kind === 'claude' ? [valueOf(x)] : [])));
  const how = me.initiative ?? 'suggest';
  return (
    <section className={f.block} aria-label="On my mind">
      <h3 className={f.title}>On my mind</h3>
      {pace === 'off' && !thoughts.length ? null : (
        <div className={s.cloud} data-thinking={thinking || undefined}>
          <CreatureFace bot={me} mood={thinking ? 'working' : item.paused ? 'asleep' : 'idle'} size={34} />
          <div className={s.puff}>
            {thinking ? (
              <span className={s.now}>
                Thinking
                <i />
                <i />
                <i />
              </span>
            ) : ahead.length && !item.paused && pace !== 'off' ? (
              ahead.map((m) => (
                <div key={m.id} className={s.ahead}>
                  <span>{m.why}</span>
                  <small>{whenOf(m, state.metrics?.[item.id]?.[m.when?.metric ?? '']?.label, state.metrics?.[item.id]?.[m.when?.metric ?? '']?.unit)}</small>
                  <IconButton size="small" icon="x" label={`Don’t think about “${m.why}”`} onClick={() => void a.act(() => a.api.momentDrop(item.id, m.id))} />
                </div>
              ))
            ) : (
              <span className={s.now}>{item.paused ? 'Asleep. I think once I’m on.' : pace === 'off' ? 'Nothing. I only do my job.' : 'Nothing yet.'}</span>
            )}
          </div>
          {item.from ? null : (
            <button type="button" className={f.link} disabled={thinking} onClick={() => void a.act(() => a.api.think(item.id))}>
              Think Now
            </button>
          )}
        </div>
      )}
      {thoughts.length ? (
        <ul className={s.past} aria-label="What I thought lately">
          {thoughts.slice(0, all ? undefined : SHOWN).map((t) => (
            <li key={t.id}>
              <button type="button" aria-expanded={open === t.id} title="How I got there" onClick={() => setOpen(open === t.id ? undefined : t.id)}>
                {t.words}
              </button>
              <small>
                {ago(t.at)}
                {DID[t.did] ? (
                  <b>
                    <Icon name={DID[t.did]!.icon} size={10} /> {DID[t.did]!.label}
                  </b>
                ) : null}
              </small>
              {open === t.id ? <HowIThought thought={t} /> : null}
            </li>
          ))}
          {thoughts.length > SHOWN ? (
            <button type="button" className={f.link} aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Fewer' : `All ${thoughts.length} thoughts`}
            </button>
          ) : null}
        </ul>
      ) : null}
      <Choice label="I think by myself" value={pace} options={PACES} onPick={(thinks) => save({ bot: { thinks } })} />
      <p className={s.means}>{PACE_SAYS[pace]}</p>
      <Choice label="When something comes up, I" value={how} options={WAYS} onPick={(initiative) => save({ bot: { initiative } })} />
      <Example item={item} how={how} />
      {item.from && picks.size ? (
        <div className={f.choice}>
          <span>I think with</span>
          <Select label="Agent and model" size="small" value={picks.size === 1 ? [...picks][0]! : 'mixed'} placeholder="Several" options={entries} onChange={(v) => save({ steps: withModel(item.steps, choiceOf(v)) })} />
        </div>
      ) : null}
    </section>
  );
}

function Choice<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: ReadonlyArray<{ readonly value: T; readonly label: string }>; onPick: (v: T) => void }) {
  return (
    <div className={s.choice}>
      <span>{label}</span>
      <div className={f.pills} role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={f.pill} data-on={o.value === value ? '' : undefined} onClick={() => onPick(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** What you would get, said with a number of its own when it keeps one: the difference shows better than it reads. */
function Example({ item, how }: { item: Sentinel; how: Initiative }) {
  const metric = Object.values(useSentinelState().metrics?.[item.id] ?? {}).find((m) => m.kind === 'number' && m.points.length);
  const what = metric ? `${metric.label} is ${formatMetric(metric.points.at(-1)!.value, metric.unit)}, and that’s not like it.` : 'Something here is not like it was yesterday.';
  return (
    <div className={s.example} aria-hidden="true" key={how}>
      <span>
        {what}
        {how === 'act' ? <em>I looked: it began with this morning’s deploy.</em> : null}
        {how === 'suggest' ? (
          <span className={s.taps}>
            <b data-first="">Find Out Why</b>
            <b>Leave It</b>
          </span>
        ) : null}
      </span>
    </div>
  );
}

function whenOf(m: Moment, label: string | undefined, unit: MetricUnit | undefined): string {
  if (m.at === undefined) return m.when ? `when ${label ?? m.when.metric} goes ${m.when.is === 'above' ? 'over' : 'under'} ${formatMetric(m.when.value, unit)}` : '';
  if (m.at <= Date.now()) return 'as soon as I can';
  const d = new Date(m.at);
  const days = Math.round((new Date(m.at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return days === 0 ? `today at ${time}` : days === 1 ? `tomorrow at ${time}` : days < 7 ? `${d.toLocaleDateString([], { weekday: 'long' })} at ${time}` : d.toLocaleDateString([], { day: 'numeric', month: 'long' });
}

function ago(at: number): string {
  const min = Math.round((Date.now() - at) / 60_000);
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 24 * 60 ? `${Math.round(min / 60)} h ago` : new Date(at).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}
