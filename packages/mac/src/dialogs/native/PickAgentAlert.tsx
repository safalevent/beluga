import { useState } from 'react';
import { agentEntries } from '../../chat/ModelPicker.js';
import { myModel, myRuntime } from '../../chat/my-agent.js';
import { useRuntimesIn } from '../../components/agent-options.js';
import { Alert } from '../../components/Alert.js';
import { Select } from '../../components/Select.js';
import { SplitPaneProvider, useApp, useBeluga } from '../../lib/beluga.js';
import type { NativeSheet } from '../../lib/sheets.js';
import { choicesThere, pickOfChoice } from '../../machines/moved-agent.js';

type PickAgentSheet = Extract<NativeSheet, { kind: 'pick_agent' }>;

interface PickAgentAlertProps {
  readonly sheet: PickAgentSheet;
  readonly close: () => void;
}

/**
 * A chat moves to a computer that doesn't have its agent or model: pick one that computer has, and
 * the move goes on with it. Nothing went wrong, so there is nothing for an agent to fix; Cancel
 * leaves the chat where it is. The list is that computer's own, never the page's.
 */
export function PickAgentAlert({ sheet, close }: PickAgentAlertProps) {
  const { ui } = useBeluga();
  return (
    <SplitPaneProvider client={sheet.client} ui={ui}>
      <PickThere sheet={sheet} close={close} />
    </SplitPaneProvider>
  );
}

function PickThere({ sheet, close }: PickAgentAlertProps) {
  const there = useRuntimesIn();
  const runtime = useApp((st) => myRuntime(st.prefs));
  const model = useApp((st) => myModel(st.prefs));
  const { options, first } = choicesThere(there, { runtime, label: '', ...(model ? { model } : {}) });
  const [picked, setPicked] = useState<string>();
  // A model that went away while this was open is no pick.
  const value = options.some((o) => o.value === picked) ? picked : first;
  const title = `${sheet.missing} isn’t on ${sheet.place}`;
  if (value === undefined) {
    return <Alert title={title} message={`${sheet.place} has no other agent ready either. Set one up there in Settings › Agent, then continue again. The chat stays where it is.`} confirm={{ label: 'OK', onClick: close }} cancel={false} onCancel={close} />;
  }
  const go = (): void => {
    close();
    sheet.run(pickOfChoice(value, there, runtime));
  };
  return (
    <Alert title={title} icon="info" tone="info" message="Choose a model to continue with." confirm={{ label: 'Continue', onClick: go }} onCancel={close}>
      <Select label="Model to continue with" value={value} onChange={setPicked} options={agentEntries(options)} width="full" />
    </Alert>
  );
}
