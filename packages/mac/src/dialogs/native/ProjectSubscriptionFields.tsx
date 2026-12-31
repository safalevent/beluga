import { useState } from 'react';
import { SUBSCRIPTION_RUNTIMES, type SubscriptionRuntime, projectSubscription, subscriptionsFor } from '@beluga/shared/subscriptions.js';
import { Field, Popup } from '../../components/FormSheet.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { thisComputer } from '../../lib/os-words.js';
import { useSubscriptionCheck } from '../../lib/subscriptions.js';

// agent-wording: claude (the provider whose accounts these are, by name)
const LABELS: Readonly<Record<SubscriptionRuntime, string>> = { claude: 'Claude', codex: 'Codex' };
/** Not set: the provider's default, whichever that is. */
const DEFAULT = '~';

/**
 * Which of your subscriptions a project's chats use when they picked none (Project Settings, beside
 * its agent): one field for each provider you have several of. Saved with the sheet's Save.
 */
export function useSubscriptionFields(projectId: string) {
  const api = useApi();
  const all = useApp((st) => st.prefs.subscriptions);
  const states = useApp((st) => st.subscriptionState);
  useSubscriptionCheck();
  const [edits, setEdits] = useState<Partial<Record<SubscriptionRuntime, string>>>({});
  const shown = SUBSCRIPTION_RUNTIMES.map((runtime) => ({ runtime, list: subscriptionsFor(all, runtime, states), saved: projectSubscription(all, runtime, projectId) ?? DEFAULT })).filter(({ list }) => list.length > 1);
  const edited = shown.filter(({ runtime, saved }) => (edits[runtime] ?? saved) !== saved);
  return {
    changed: edited.length > 0,
    save: (): void => {
      for (const { runtime } of edited) void api.subscriptions.setProject(runtime, projectId, edits[runtime] === DEFAULT ? null : edits[runtime]);
    },
    fields: shown.map(({ runtime, list, saved }) => (
      <Field key={runtime} label={`${LABELS[runtime]} subscription`} htmlFor={`project-subscription-${runtime}`} hint={`For this project’s chats that picked none of their own. Only on ${thisComputer()}.`}>
        <Popup
          id={`project-subscription-${runtime}`}
          value={edits[runtime] ?? saved}
          onChange={(id) => setEdits({ ...edits, [runtime]: id })}
          options={[{ value: DEFAULT, label: `Your default (${list.find((s) => s.isDefault)?.name ?? ''})` }, ...list.map((s) => ({ value: s.id, label: s.name }))]}
        />
      </Field>
    )),
  };
}
