import { botOf, isNewborn } from '@beluga/core/sentinel/bot.js';
import { CLAUDE_CHANGED, type RunSummary, type Sentinel, type SentinelState, firstLine, lastRunOf } from '@beluga/core/sentinel/model.js';
import type { Need } from '../sentinel-model.js';
import { useSentinelActions } from '../use-sentinel.js';
import { Answers } from './BotMessage.js';
import { Cta, Ctas } from './Ctas.js';
import { type Glance, glanceOf, splitSaid } from './glance.js';
import { useLastSaid } from './use-mood.js';

/** What one that waits for you says and shows, the same on its card and in the sidebar: what it asks, and one thing that helps to answer. */
export interface Waiting {
  readonly main: string;
  readonly why?: string;
  /** What is behind it already: the work, and that it was checked. */
  readonly done?: readonly string[];
  readonly about?: Glance;
  readonly at?: number;
}

export function useWaiting(item: Sentinel, need: Need, state: SentinelState, now: number): Waiting {
  const last = lastRunOf(state, item.id);
  const said = useOwnWords(item, last);
  const ask = need.kind === 'ask' ? need.ask : undefined;
  // It says itself why it stopped, when it looked into it.
  const words = need.kind === 'failing' && said && said.at >= (last?.endedAt ?? 0) ? plainOf(said.text) : need.kind === 'draft' ? 'I’m ready. Turn me on?' : need.kind === 'changed' ? 'What I may do has changed. Is that right?' : need.detail;
  const { main, rest } = splitSaid(words);
  const review = need.kind === 'merge' ? need.run.steps.find((x) => x.state === 'running')?.why : undefined;
  const about = ask ? (ask.metric ? glanceOf(state, item, now, ask.metric) : undefined) : need.kind === 'failing' ? glanceOf(state, item, now) : undefined;
  const done = review ? [...item.steps.filter((_, i) => last?.steps[i]?.state === 'done').map((x) => x.name), review.replace(/ · .*$/, '')].slice(-2) : undefined;
  const why = about || done ? undefined : splitSaid(ask?.thought ?? rest ?? '').first;
  const at = ask?.at ?? (need.kind === 'merge' ? need.run.waitingSince : last?.endedAt);
  return { main, ...(why ? { why } : {}), ...(done ? { done } : {}), ...(about ? { about } : {}), ...(at ? { at } : {}) };
}

/** Its own last words, unless a run has found something since (one that only keeps a number says nothing in its chat). */
export function useOwnWords(item: Sentinel, last: RunSummary | undefined): { readonly text: string; readonly at: number } | undefined {
  const said = useLastSaid(item.id);
  return said && !said.you && !(last?.endedAt && last.state === 'done' && last.endedAt > said.at + 60_000) ? said : undefined;
}

/** The first line of a message with its marks taken off. */
export const plainOf = (text: string): string => firstLine(text, 280).replace(/[*_`]+/g, '');

/** What it needs from you, answered in place. `slim`: in the sidebar. */
export function Settle({ need, slim }: { need: Need; slim?: boolean }) {
  const a = useSentinelActions();
  if (need.kind === 'ask') return <Answers sentinel={need.sentinel} askId={need.ask.id} size={slim ? 'slim' : 'large'} />;
  if (need.kind === 'merge') {
    const { run } = need;
    return (
      <Ctas slim={slim}>
        <Cta main tone="merge" icon="merge" onTap={() => void a.act(() => a.api.decide(run.id, 'merge'), run.pr ? `Merged #${run.pr.number}` : 'Merged')}>
          Merge
        </Cta>
        <Cta onTap={() => void a.act(() => a.api.decide(run.id, 'skip'), run.pr ? `#${run.pr.number} stays open` : 'Not now')}>Not Now</Cta>
      </Ctas>
    );
  }
  const open = (label: string) => <Cta onTap={() => a.open(need.sentinel.id)}>{label}</Cta>;
  if (isNewborn(need.sentinel)) return null;
  if (need.kind === 'trouble') return <Ctas slim={slim}>{open(`Open ${botOf(need.sentinel).name}`)}</Ctas>;
  const stopped = need.sentinel.pausedWhy !== undefined && need.sentinel.pausedWhy !== CLAUDE_CHANGED;
  return (
    <Ctas slim={slim}>
      <Cta main icon="play" onTap={() => void a.setPaused(need.sentinel, false)}>
        {stopped ? 'Resume' : 'Turn On'}
      </Cta>
      {open(stopped ? 'What Happened' : 'Look First')}
    </Ctas>
  );
}
