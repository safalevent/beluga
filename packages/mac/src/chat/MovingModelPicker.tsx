import { type ComponentProps, type ReactNode, useEffect, useRef } from 'react';
import { Icon } from '../components/Icon.js';
import { useFactoryPicked } from '../factory/item/use-factory-item.js';
import { subscribePick } from '../factory/item/runs-with-pick.js';
import { SplitPaneProvider, useApp, useBeluga, useMachine } from '../lib/beluga.js';
import { missingWords, fitThere } from '../machines/moved-agent.js';
import { useMachinePane } from '../machines/pane-clients.js';
import { BEST, HERE, type RunsOn, asleep } from '../machines/runs-on-model.js';
import type { SwitchControl } from '../machines/switch-on-send.js';
import { usePlaceMachines } from '../machines/places.js';
import { ModelPicker } from './ModelPicker.js';
import { myRuntime } from './my-agent.js';
import s from './picker.module.css';

/**
 * The agent picker for work that runs on another computer than the page's: that computer's agents,
 * sign-ins and models, not those of the one you're looking at. `MovingModelPicker`: a chat or
 * worktree Runs on takes elsewhere with your next message. `NewWorkModelPicker`: work not made yet.
 */

/** Draws `children` with that computer's state, without being on a page of it. */
function OnComputer({ id, place, children }: { readonly id: string; readonly place: string; readonly children: ReactNode }) {
  const { home, ui } = useBeluga();
  const pane = useMachinePane(id, home, ui.windowStore);
  if (!pane.client) return <NotKnownYet place={place} why={pane.error ? 'didn’t answer' : 'is connecting'} />;
  return (
    <SplitPaneProvider client={pane.client} ui={ui}>
      {children}
    </SplitPaneProvider>
  );
}

function NotKnownYet({ place, why }: { readonly place: string; readonly why: string }) {
  return (
    <button type="button" className={s.chip} disabled aria-label="Agent, model and effort" title={`${place} ${why}, so its agents can’t be listed yet`}>
      <span className={s.chipText}>Agent on {place}</span>
      <Icon name="chevronDown" size={9} />
    </button>
  );
}

export function MovingModelPicker({ control }: { readonly control: SwitchControl }) {
  const { home, ui } = useBeluga();
  const target = control.target;
  const factory = useFactoryPicked(target?.machine?.id);
  if (!target) return null;
  const place = target.place.name;
  // Asleep: nothing to ask until Send wakes it. If its agent isn't there, it stays and says so.
  if (target.asleep) return <NotKnownYet place={place} why="is asleep" />;
  if (target.machine && !factory) {
    return (
      <OnComputer id={target.machine.id} place={place}>
        <Moving control={control} place={place} />
      </OnComputer>
    );
  }
  // A factory's accounts and models come with its view, as for new work there.
  return (
    <SplitPaneProvider client={home} ui={ui}>
      {factory ? <MovingToFactory control={control} factory={factory} /> : <Moving control={control} place={place} />}
    </SplitPaneProvider>
  );
}

function Moving({ control, place }: { readonly control: SwitchControl; readonly place: string }) {
  const runtimes = useApp((st) => st.runtimes);
  const models = useApp((st) => st.models);
  const runtime = useApp((st) => myRuntime(st.prefs));
  const picked = control.pending?.agent;
  const fit = picked ? { pick: picked } : fitThere(control.carried, { runtimes, models }, runtime);
  const missing = 'missing' in fit ? { ask: missingWords(fit.missing, place) } : {};
  return <ModelPicker channel="draft" draft={'pick' in fit ? fit.pick : {}} onDraft={control.pickAgent} agents scope={`on ${place}`} {...missing} />;
}

function MovingToFactory({ control, factory }: { readonly control: SwitchControl; readonly factory: NonNullable<ReturnType<typeof useFactoryPicked>> }) {
  // A row there picks the account too (runs-with-pick.ts), and a local model is only that: either is your pick.
  const latest = useRef(control);
  latest.current = control;
  useEffect(() => subscribePick(() => latest.current.pickAgent(latest.current.pending?.agent ?? {})), []);
  const ask = control.askOnFactory(factory);
  return <ModelPicker channel="draft" draft={control.pending?.agent ?? {}} onDraft={control.pickAgent} agents scope={`on ${factory.name}`} factory={factory} {...(ask ? { ask } : {})} />;
}

type PickerProps = ComponentProps<typeof ModelPicker>;

/** The picker for new work Runs on sends to `runsOn`: nothing picked is that computer's default, so its default shows. */
export function NewWorkModelPicker({ runsOn, ...props }: PickerProps & { readonly runsOn: RunsOn }) {
  const page = useMachine();
  const machines = usePlaceMachines();
  const factory = useFactoryPicked(runsOn);
  const machine = page || factory || runsOn === HERE || runsOn === BEST ? undefined : machines.find((m) => m.id === runsOn);
  if (!machine) return <ModelPicker {...props} />;
  if (asleep(machine)) return <NotKnownYet place={machine.name} why="doesn’t answer now" />;
  // The project's id is this computer's: there it is another one.
  const { project: _project, ...there } = props;
  return (
    <OnComputer id={machine.id} place={machine.name}>
      <ModelPicker {...there} />
    </OnComputer>
  );
}
