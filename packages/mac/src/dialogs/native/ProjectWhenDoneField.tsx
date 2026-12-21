import { type ReactNode, useState } from 'react';
import { landTarget, type WhenDonePick, type WhenDoneProject } from '@beluga/shared/when-done.js';
import { Field, Popup } from '../../components/FormSheet.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';

/** '~': no pick of the project's own, Settings' When done counts. */
type Pick = WhenDonePick | '~';

export interface WhenDoneFields {
  readonly fields: ReactNode;
  readonly changed: boolean;
  readonly save: () => void;
}

/**
 * A project's When done default (BLG-973), in Project Settings › General: where its new worktrees'
 * work goes when no pick comes with one (a chat's worktree, a board task, a thread), or Settings'.
 * The new-worktree box's When done remembers its pick here too.
 */
export function useWhenDoneField(project: (WhenDoneProject & { readonly id: string; readonly base: string }) | undefined): WhenDoneFields {
  const api = useApi();
  const { client } = useBeluga();
  const global = useApp((st) => st.prefs.whenDone ?? 'branch');
  const now: Pick = project?.scripts?.whenDone ?? '~';
  const [pick, setPick] = useState<Pick>(now);
  const into = landTarget(project?.base ?? 'main');
  const pending = Boolean(project?.plastic?.native && project.plastic.pendingChanges);
  const words = (p: WhenDonePick): string => (p === 'land' ? `Straight to ${into}` : 'On its branch');
  const fields = (
    <Field label="When done" htmlFor="when-done" hint={pending ? 'Its tasks keep their work as pending changes (A task’s work): that comes first.' : 'Where a new worktree’s work goes each time its agent finishes, when nothing else is picked. The branch button changes it for one worktree.'}>
      <Popup<Pick>
        id="when-done"
        value={pick}
        onChange={setPick}
        options={[
          { value: '~', label: `Same as Settings (${words(global)})`, icon: 'sparkles' },
          { value: 'branch', label: words('branch'), icon: 'branch' },
          { value: 'land', label: words('land'), icon: 'merge' },
        ]}
      />
    </Field>
  );
  return {
    fields,
    changed: pick !== now,
    save: () => {
      if (!project || pick === now) return;
      api.projects.setWhenDone(project.id, pick === '~' ? null : pick).catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
    },
  };
}
