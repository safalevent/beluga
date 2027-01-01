import { useState } from 'react';
import { MUTE_MAX_DAYS, mutePresets } from '@beluga/shared/agent-mute.js';
import { CustomTimeSheet } from '../components/CustomTime.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Button, Tip } from '../components/ui.js';
import { wakeWords } from '../layout/attention-model.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';

/** Until when you muted this external agent or plugin; undefined when it isn't muted. */
export function useMutedUntil(id: string | undefined): number | undefined {
  const until = useApp((st) => (id ? st.agentMutes?.[id] : undefined));
  return until !== undefined && until > Date.now() ? until : undefined;
}

/** What the bar above its chats adds while it is muted. */
export const mutedWords = (until: number | undefined): string | null => (until === undefined ? null : ` · notifications muted until ${wakeWords(until, Date.now())}`);

/** Mute Notifications in the bar above the chats of an external agent or a plugin: a menu of times, then Unmute. `from`: whose notifications, in words. */
export function MuteNotifications({ agent, from }: { readonly agent: { readonly id: string; readonly name: string }; readonly from: string }) {
  const api = useApi();
  const { client } = useBeluga();
  const [custom, setCustom] = useState(false);
  const mutedUntil = useMutedUntil(agent.id);
  const mute = (at: number | null): void => void api.external.setMuted(agent.id, at).catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
  const times = (): ActionItem[] => {
    const now = Date.now();
    return [...mutePresets(now).map((p) => ({ label: p.label, keys: wakeWords(p.at, now), onSelect: () => mute(p.at) })), { label: 'Custom…', separate: true, onSelect: () => setCustom(true) }];
  };
  return (
    <>
      {mutedUntil === undefined ? (
        <ActionsDropdown items={times()}>
          <Button size="small" title={`No notifications from ${from}, unless they need you`}>Mute Notifications</Button>
        </ActionsDropdown>
      ) : (
        <Tip label={`Get notifications from ${from} again`}>
          <Button size="small" onClick={() => mute(null)}>Unmute Notifications</Button>
        </Tip>
      )}
      {custom ? <CustomTimeSheet title={`Mute Notifications from ${agent.name}`} icon="bell" confirm="Mute" maxDays={MUTE_MAX_DAYS} pick={mute} close={() => setCustom(false)} /> : null}
    </>
  );
}
