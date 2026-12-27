import { CLAUDE_AGENT } from '@beluga/protocol.js';
import { LOCAL_RUNTIME } from '@beluga/shared/local-endpoints.js';
import { agentChoiceLabel, agentChoices, agentForChoice, choiceForAgent } from '@beluga/ui/agent-choice.js';
import { agentEntries, myRuntime } from '../chat/ModelPicker.js';
import { useApi, useApp } from '../lib/beluga.js';
import { ThreadLimitsSettings } from './AgentThreadsSettings.js';
import { ChangedSettings } from './ChangedSettings.js';
import { ChatLimitSettings } from './ChatLimitSettings.js';
import { ClaudeCodePathSettings } from './ClaudeCodePathSettings.js';
import { ContextSettings } from './ContextSettings.js';
import { HeavyWorkSettings } from './HeavyWorkSettings.js';
import { LaunchFlagsSettings } from './LaunchFlagsSettings.js';
import { ParallelSettings } from './ParallelSettings.js';
import { WebAccessSettings } from './WebAccessSettings.js';
import { Group, Row, Select, Switch } from './settings-controls.js';

/** Who names chats: any model of an agent that can answer one short question on its own (a local model can't yet). */
function ChatNameModelRow() {
  const api = useApi();
  const p = useApp((st) => st.prefs);
  const runtimes = useApp((st) => st.runtimes);
  const models = useApp((st) => st.models);
  const mine = myRuntime(p);
  const small = mine === CLAUDE_AGENT.runtime || mine === LOCAL_RUNTIME ? 'Haiku (default)' : `${runtimes.find((r) => r.id === mine)?.label ?? mine}’s small model (default)`;
  return (
    <Row label="Model for chat names">
      <Select
        label="Model for chat names"
        value={p.chatNameAgent ? choiceForAgent(p.chatNameAgent) : ''}
        onChange={(v) => void api.session.setPrefs({ chatNameAgent: v ? agentForChoice(v, runtimes) : null })}
        options={[{ value: '', label: small }, ...agentEntries(agentChoices(runtimes, models).filter((c) => c.runtime !== LOCAL_RUNTIME))]}
        placeholder={agentChoiceLabel(p.chatNameAgent, runtimes, models)}
      />
    </Row>
  );
}

/** Settings › Advanced › Options: what most people never need, one click away. */
export function AdvancedPane() {
  const api = useApi();
  const p = useApp((st) => st.prefs);
  return (
    <>
      <WebAccessSettings />
      <Group title="Chats">
        <Row label="A chat can run its own plan" detail="Ask a chat to turn the conversation into a plan. It shows in the Plan tab.">
          <Switch label="Chat plans" on={p.chatPlans} onChange={(v) => void api.session.setPrefs({ chatPlans: v })} />
        </Row>
        {p.nameChats ? <ChatNameModelRow /> : null}
      </Group>
      <LaunchFlagsSettings />
      <ClaudeCodePathSettings />
      <ChangedSettings />
    </>
  );
}

/** Settings › Advanced › Limits: how much runs at once, and how long a chat gets. */
export function LimitsPane() {
  const threads = useApp((st) => st.prefs.agentThreads ?? false);
  return (
    <>
      <ParallelSettings />
      <HeavyWorkSettings />
      <ContextSettings />
      <ChatLimitSettings />
      {threads ? <ThreadLimitsSettings /> : null}
    </>
  );
}
