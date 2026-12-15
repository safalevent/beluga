import { useEffect, useLayoutEffect, useState } from 'react';
import { type Plan, planForHome, plansOfHome } from '@beluga/core/plans/model.js';
import { Icon } from '../components/Icon.js';
import { Button, Empty } from '../components/ui.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { useBeluga } from '../lib/beluga.js';
import { setPlanReading } from '../lib/panel.js';
import { openSheet } from '../lib/sheets.js';
import { OPEN_DECISION } from './plan-ask-model.js';
import { PlanStage } from './PlanStage.js';
import { rememberPlanPlace } from './use-plan-place.js';
import { titleOf } from './plans-model.js';
import { usePlanActions, usePlans } from './use-plans.js';
import c from './chat-plan.module.css';

/** What a chat's agent is asked when you click New Plan: the same words you'd type (its plan_open does the rest). */
export const NEW_PLAN_ASK = 'Turn this conversation into a new plan.';

/**
 * A chat's Plan tab (chatPlans): its current plan, on the Plan page's stage; once it's closed, New
 * Plan. Close Plan and Earlier Plans (closed or done, read-only) are in the plan's own ••• menu, so
 * the plan has the tab's whole height.
 */
export function ChatPlanPanel({ channel }: { channel: string }) {
  const state = usePlans();
  const current = planForHome(state, channel);
  const earlier = plansOfHome(state, channel).filter((p) => p.id !== current?.id && (p.closedAt || p.status === 'done'));
  const [reading, setReading] = useState<string>();
  // A new current plan (or another chat): back to it.
  useEffect(() => setReading(undefined), [current?.id, channel]);
  const shown = reading ? earlier.find((p) => p.id === reading) : undefined;
  // The strip above the chat says nothing the tab says; reading an earlier plan, it still speaks for the current one.
  const other = Boolean(shown);
  useLayoutEffect(() => {
    setPlanReading(other);
    return () => setPlanReading(false);
  }, [other]);
  // Decide… (the canvas, the outline, a task's details): the plan's chat is the one beside this panel, where its card asks you.
  useEffect(() => {
    document.addEventListener(OPEN_DECISION, focusChat);
    return () => document.removeEventListener(OPEN_DECISION, focusChat);
  }, []);
  const { open } = usePlanActions();
  const closeItem = useCloseItem(current);
  const plan = shown ?? current;
  const older: ActionItem[] = earlier.map((p) => ({ label: titleOf(p), hint: whenWords(p), checked: p.id === reading, onSelect: () => setReading(p.id) }));
  if (!plan) return <NoPlan channel={channel} earlier={earlier} onRead={setReading} />;
  const menu: ActionItem[] = [...(older.length ? [{ label: 'Earlier Plans', submenu: older, onSelect: () => undefined }] : []), ...(shown || !closeItem ? [] : [closeItem])];
  const reads = shown ? { back: current ? 'Current Plan' : 'Back', onBack: () => setReading(undefined) } : undefined;
  return <PlanStage key={plan.id} planId={plan.id} readOnly={other} back={false} decide={focusChat} tab={{ menu, open: () => (rememberPlanPlace(plan.id, 'plan'), open(plan.id)), ...(reads ? { reading: reads } : {}) }} />;
}

/** Close the current plan, after a confirm: kept, read-only, among the earlier plans. `fromRow`: its sidebar row's menu (its chat may be gone). */
export function useCloseItem(plan: Plan | undefined, fromRow = false): ActionItem | undefined {
  const { api, act } = usePlanActions();
  if (!plan) return undefined;
  return {
    label: 'Close Plan…',
    onSelect: () =>
      openSheet({
        kind: 'confirm',
        title: `Close the plan “${titleOf(plan)}”?`,
        message: fromRow
          ? 'It leaves the sidebar and stays as a record you can read but not change.'
          : 'It stays in this chat as a record you can read but not change. Running tasks finish their turn; no new task starts. Then this chat can open a new plan.',
        confirm: 'Close Plan',
        run: () => void act(() => api.close(plan.id), 'Plan closed'),
      }),
  };
}

/** The chat has no current plan: New Plan asks its agent to turn the conversation into one. The earlier ones are a click away. */
function NoPlan({ channel, earlier, onRead }: { channel: string; earlier: readonly Plan[]; onRead: (id: string) => void }) {
  const { client } = useBeluga();
  const { act } = usePlanActions();
  return (
    <div className={c.none}>
      <Empty icon="flag" title="No current plan" detail="A new plan starts from this conversation." action={<Button variant="primary" icon="plus" onClick={() => void act(() => client.api.session.submit(NEW_PLAN_ASK, { channel }))}>New Plan</Button>} />
      {earlier.length ? (
        <section className={c.earlier} aria-labelledby="earlier-plans">
          <h4 id="earlier-plans">Earlier Plans</h4>
          {earlier.map((p) => (
            <button key={p.id} type="button" onClick={() => onRead(p.id)}>
              <Icon name="flag" size={13} />
              <span className={c.name}>{titleOf(p)}</span>
              <span className={c.when}>{whenWords(p)}</span>
            </button>
          ))}
        </section>
      ) : null}
    </div>
  );
}

const whenWords = (p: Plan): string => `${p.closedAt ? 'Closed' : 'Done'} ${new Date(p.closedAt ?? p.updatedAt ?? p.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;

/** The chat beside the panel: its composer takes the focus (its question card sits right above it). */
function focusChat(): void {
  document.dispatchEvent(new CustomEvent('beluga:focus-composer'));
}
