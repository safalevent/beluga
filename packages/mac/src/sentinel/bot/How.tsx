import { useEffect, useState } from 'react';
import { botChannel } from '@beluga/core/sentinel/bot.js';
import type { RunSummary, Sentinel, Thought } from '@beluga/core/sentinel/model.js';
import { Button } from '../../components/ui.js';
import { Icon } from '../../components/Icon.js';
import { useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { clockOf } from '../sentinel-model.js';
import { useSentinelActions } from '../use-sentinel.js';
import { type Beat, howIDidIt, howIThought } from './beats.js';
import s from './how.module.css';

/** What it looked at, before the rest is a click away. */
const LOOKED_SHOWN = 4;
/** The end of what a failed step printed: where the reason usually is. */
const TAIL_LINES = 6;

/** How a run went, told under what it said: the way there, and what you can do about it. */
export function HowIDidIt({ item, run, when, after }: { item: Sentinel; run: RunSummary; /** When it told you, as the chat says it. */ when: string; /** The run failed, and it thought about it. */ after?: Thought | undefined }) {
  const a = useSentinelActions();
  const api = useApi();
  const items = useApp((st) => st.sentinel.items);
  const failed = run.state === 'failed';
  const printed = usePrinted(run, failed);
  const theirs = item.from?.edit === false;
  return (
    <div className={s.how} data-how={run.id}>
      <Beats beats={howIDidIt(run, item, (id) => items.find((x) => x.id === id)?.name, after)} printed={printed} />
      <div className={s.acts}>
        {theirs ? null : failed ? (
          <Button size="small" icon="refresh" onClick={() => void a.runNow(item)}>
            Try Again
          </Button>
        ) : item.from ? null : (
          // Your words, sent as you: what it said is not repeated in them, it finds the run by its time.
          <Button size="small" icon="refresh" onClick={() => void a.act(() => api.session.submit(`Check again what you told me at ${when}. Does it still hold?`, { channel: botChannel(item.id) }))}>
            Check Again
          </Button>
        )}
        {theirs || item.from ? null : <NotRight when={when} />}
        <span className={s.grow} />
        <button type="button" className={s.more} onClick={() => a.openRun(run.id)}>
          Every Detail
          <Icon name="arrowRight" size={10} />
        </button>
      </div>
    </div>
  );
}

/** How a thought went: why it woke, what it looked at, what it decided. */
export function HowIThought({ thought, when }: { thought: Thought; /** It told you something: when. */ when?: string }) {
  return (
    <div className={s.how} data-how={thought.id}>
      <Beats beats={howIThought(thought)} />
      {when ? (
        <div className={s.acts}>
          <NotRight when={when} />
        </div>
      ) : null}
    </div>
  );
}

/** The start of your correction, in the message box: you finish it, and it learns from it. */
function NotRight({ when }: { when: string }) {
  const { ui } = useBeluga();
  return (
    <Button
      size="small"
      variant="quiet"
      onClick={() => {
        const words = `What you told me at ${when} isn’t right: `;
        ui.patch({ focus: 'chat', buffer: words, cursor: words.length, suggestHidden: true });
        document.dispatchEvent(new CustomEvent('beluga:focus-composer'));
      }}
    >
      That’s Not Right
    </Button>
  );
}

/** The last lines a failed step printed (read only when you look). */
function usePrinted(run: RunSummary, wanted: boolean): string | undefined {
  const a = useSentinelActions();
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    a.api
      .runGet(run.id)
      .then((d) => {
        const out = d.run.steps.find((x) => x.state === 'failed')?.output?.trim();
        if (alive && out) setText(out.split('\n').slice(-TAIL_LINES).join('\n'));
      })
      // Its files are gone (an old run): the reason above is what there is.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [a, run.id, wanted]);
  return text;
}

function Beats({ beats, printed }: { beats: readonly Beat[]; printed?: string | undefined }) {
  // A time is said once, where it changes.
  const shown = beats.map((b, i) => (b.at === undefined || beats.slice(0, i).some((x) => x.at !== undefined && clockOf(x.at) === clockOf(b.at!)) ? undefined : clockOf(b.at)));
  return (
    <ol className={s.beats}>
      {beats.map((b, i) => (
        <li key={b.key} className={s.beat} data-mark={b.mark}>
          <time>{shown[i]}</time>
          <i aria-hidden="true" />
          <div>
            <p>
              {b.text}
              {b.note ? <small>{b.note}</small> : null}
            </p>
            {b.thought ? <q>{b.thought}</q> : null}
            {b.looked ? <Looked lines={b.looked} /> : null}
            {b.why ? <p className={s.why}>{b.why}</p> : null}
            {b.mark === 'failed' && printed && printed !== b.why ? <pre className={`${s.printed} selectable`}>{printed}</pre> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Looked({ lines }: { lines: readonly string[] }) {
  const [all, setAll] = useState(false);
  const rest = lines.length - LOOKED_SHOWN;
  return (
    <ul className={s.looked}>
      {lines.slice(0, all || rest === 1 ? undefined : LOOKED_SHOWN).map((l) => (
        <li key={l} title={l}>
          {l}
        </li>
      ))}
      {rest > 1 ? (
        <li>
          <button type="button" className={s.more} aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Fewer' : `${rest} more`}
          </button>
        </li>
      ) : null}
    </ul>
  );
}
