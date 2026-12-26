import type { ReactNode } from 'react';
import { botChannel, botOf } from '@beluga/core/sentinel/bot.js';
import { isChoice } from '@beluga/core/sentinel/minds.js';
import type { ModelChoice, Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { type DraftPick, ModelPicker } from '../../chat/ModelPicker.js';
import { myRuntime } from '../../chat/my-agent.js';
import { IconButton } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { withModel } from '../StepModels.js';
import { useSentinelState } from '../use-sentinel.js';
import f from './inside.module.css';
import s from './thinks-with.module.css';

/**
 * What it thinks with: the agent, model and effort for talking with you, for its own thoughts and
 * for its work, each in the picker every chat has. Nothing chosen: as its chat, else as Beluga.
 * Saying it in its chat does the same (thinks_with).
 */
export function ThinksWith({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const minds = botOf(item).minds;
  const chat = useSentinelState().chats?.chats.find((c) => c.sentinelId === item.id);
  const mine = useApp((st) => myRuntime(st.prefs));
  const talk: ModelChoice = { ...(chat?.agent ? { runtime: chat.agent.runtime } : {}), ...(chat?.model ? { model: chat.model } : {}), ...(chat?.effort === undefined ? {} : { effort: chat.effort ?? 'auto' }) };
  const talks = isChoice(talk);
  // Steps on a model of their own: one for all of them is what its work runs on.
  const own = item.steps.flatMap((x) => (x.kind === 'claude' && (x.runtime || x.model) ? [{ ...(x.runtime ? { runtime: x.runtime } : {}), ...(x.model ? { model: x.model } : {}), ...(x.effort ? { effort: x.effort } : {}) }] : []));
  const mixed = new Set(own.map((c) => JSON.stringify(c))).size > 1 || (own.length > 0 && own.length < item.steps.filter((x) => x.kind === 'claude').length);
  const work = own.length && !mixed ? own[0] : minds?.work;
  const change = (patch: { readonly thoughts?: ModelChoice | undefined; readonly work?: ModelChoice | undefined }, steps?: Sentinel['steps']): void => save({ bot: { minds: { ...minds, ...patch } as NonNullable<typeof minds> }, ...(steps ? { steps } : {}) });
  /** What was picked, kept; the default picked where the chat has another says so. */
  const picked = (d: DraftPick): ModelChoice | undefined => {
    const c = choiceOf(d);
    return isChoice(c) ? c : talks ? { runtime: mine } : undefined;
  };
  const as = talks ? 'Same as our chat' : 'Same as Beluga';
  return (
    <section className={f.block} aria-label="What I think with">
      <h3 className={f.title}>What I think with</h3>
      <div className={s.rows}>
        <Row label="Talking with you" says={talks ? undefined : 'Same as Beluga'}>
          <ModelPicker channel={botChannel(item.id)} scope="for our chat" />
        </Row>
        <Row label="My own thoughts" says={isChoice(minds?.thoughts) ? undefined : as} reset={isChoice(minds?.thoughts) ? () => change({ thoughts: undefined }) : undefined}>
          <ModelPicker channel="" agents draft={draftOf(minds?.thoughts ?? talk, mine)} onDraft={(d) => change({ thoughts: picked(d) })} scope="for what I think by myself" />
        </Row>
        <Row label="My work" says={mixed ? 'Some steps have their own' : isChoice(work) ? undefined : as} reset={isChoice(work) || mixed ? () => change({ work: undefined }, withModel(item.steps, {}) as Sentinel['steps']) : undefined}>
          <ModelPicker channel="" agents draft={draftOf(work ?? talk, mine)} onDraft={(d) => change({ work: picked(d) }, withModel(item.steps, {}) as Sentinel['steps'])} scope="for my work and the agents I start" />
        </Row>
      </div>
      <p className={f.also}>Or tell me in our chat: “think harder”, “use a small model for your thoughts”.</p>
    </section>
  );
}

function Row({ label, says, reset, children }: { label: string; says?: string | undefined; reset?: (() => void) | undefined; children: ReactNode }) {
  return (
    <div className={s.row} role="group" aria-label={label}>
      <span className={s.label}>
        {label}
        {says ? <small>{says}</small> : null}
      </span>
      {children}
      {reset ? <IconButton size="small" icon="undo" label="As before I had my own" onClick={reset} /> : null}
    </div>
  );
}

/** A choice as the picker shows it: another agent with its model, or your agent's model. */
const draftOf = (c: ModelChoice, mine: string): DraftPick => ({
  ...(c.runtime && c.runtime !== mine ? { agent: { runtime: c.runtime, label: '', ...(c.model ? { model: c.model } : {}) } as NonNullable<DraftPick['agent']> } : c.model ? { model: c.model } : {}),
  ...(c.effort ? { effort: c.effort as NonNullable<DraftPick['effort']> } : {}),
});
const choiceOf = (d: DraftPick): ModelChoice => ({
  ...(d.agent ? { runtime: d.agent.runtime, ...(d.agent.model ? { model: d.agent.model } : {}) } : d.model ? { model: d.model } : {}),
  ...(d.effort ? { effort: d.effort } : {}),
});
