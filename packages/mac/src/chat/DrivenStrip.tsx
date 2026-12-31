import { useEffect, useState } from 'react';
import { MUTE_MAX_DAYS, mutePresets } from '@beluga/shared/agent-mute.js';
import { CustomTimeSheet } from '../components/CustomTime.js';
import { Button, Tip, cx } from '../components/ui.js';
import { Icon } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { wakeWords } from '../layout/attention-model.js';
import { PLUGIN_AGENT, PluginStrip } from '../plugins/PluginStrip.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import s from './pr-strip.module.css';

const LEVEL_WORDS: Readonly<Record<string, string>> = { ask: 'asks you', trusted: 'trusted', full: 'full trust' };

/**
 * Above a chat an external agent started: which agent drives it and at what level. Stop ends all
 * the agent has going. Revoke also ends its grant. Mute Notifications keeps the news from all
 * its chats quiet for a while; it works on, and what needs you still rings. A level of nothing: its grant is gone.
 */
export function DrivenStrip({ workspaceId }: { workspaceId: string }) {
  // A plugin's own chat: its strip leads back to the plugin.
  const plugin = useApp((st) => findWorkspace(st.projects, workspaceId)?.startedByAgent?.id.startsWith(PLUGIN_AGENT));
  return plugin ? <PluginStrip workspaceId={workspaceId} /> : <AgentStrip workspaceId={workspaceId} />;
}

function AgentStrip({ workspaceId }: { workspaceId: string }) {
  const api = useApi();
  const { client } = useBeluga();
  const agent = useApp((st) => findWorkspace(st.projects, workspaceId)?.startedByAgent);
  const running = useApp((st) => st.log.some((l) => l.type === 'agent' && l.channel === `ws:${workspaceId}` && !['done', 'error', 'denied', 'interrupted'].includes(l.status)));
  const [level, setLevel] = useState<string | undefined>();
  const [custom, setCustom] = useState(false);
  const id = agent?.id;
  const until = useApp((st) => (id ? st.agentMutes?.[id] : undefined));
  useEffect(() => {
    if (!id) return;
    void api.external.agents().then((list) => setLevel((list as ReadonlyArray<{ id: string; level: string }>).find((a) => a.id === id)?.level), () => undefined);
  }, [api, id]);
  if (!agent) return null;
  const mutedUntil = until !== undefined && until > Date.now() ? until : undefined;
  const mute = (at: number | null): void => void api.external.setMuted(agent.id, at).catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
  const times = (): ActionItem[] => {
    const from = Date.now();
    return [...mutePresets(from).map((p) => ({ label: p.label, keys: wakeWords(p.at, from), onSelect: () => mute(p.at) })), { label: 'Custom…', separate: true, onSelect: () => setCustom(true) }];
  };
  return (
    <div className={s.strip} data-driven-strip={agent.id}>
      <div className={s.row}>
        <span className={s.main}>
          <Icon name="plug" size={13} />
          <span className={cx(s.title, mutedUntil !== undefined && s.titleMuted)}>
            Driven by {agent.name} · {level ? (LEVEL_WORDS[level] ?? level) : 'no longer connected'}
            {mutedUntil === undefined ? null : ` · notifications muted until ${wakeWords(mutedUntil, Date.now())}`}
          </span>
        </span>
        {!level ? null : mutedUntil === undefined ? (
          <ActionsDropdown items={times()}>
            <Button size="small" title={`No notifications from ${agent.name}'s chats, unless they need you`}>Mute Notifications</Button>
          </ActionsDropdown>
        ) : (
          <Tip label={`Get notifications from ${agent.name}'s chats again`}>
            <Button size="small" onClick={() => mute(null)}>Unmute Notifications</Button>
          </Tip>
        )}
        <Tip label={`Stop all that ${agent.name} has going`}>
          <Button size="small" disabled={!running} onClick={() => void api.external.stopAgent(agent.id)}>Stop</Button>
        </Tip>
        {level ? (
          <Tip label={`End ${agent.name}'s access to this Beluga`}>
            <Button size="small" tone="error" onClick={() => void api.external.revoke(agent.id).then(() => setLevel(undefined))}>Revoke</Button>
          </Tip>
        ) : null}
      </div>
      {custom ? <CustomTimeSheet title={`Mute Notifications from ${agent.name}`} icon="bell" confirm="Mute" maxDays={MUTE_MAX_DAYS} pick={mute} close={() => setCustom(false)} /> : null}
    </div>
  );
}
