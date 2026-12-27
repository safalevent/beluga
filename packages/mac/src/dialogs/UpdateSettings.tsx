import { Button } from '../components/ui.js';
import { type UpdateMode, lastCheckedLabel, statusLine } from '../lib/update-model.js';
import { checkForUpdates, openUpdateSheet, setUpdateMode, useUpdates } from '../lib/updates.js';
import { Group, Row, Select } from './settings-controls.js';

/** One pick for both of the app shell's switches (looking, and installing by itself). */
const MODES: ReadonlyArray<{ value: UpdateMode; label: string; detail: string }> = [
  { value: 'idle', label: 'Install by themselves', detail: 'Once you step away and nothing is running.' },
  { value: 'ask', label: 'Tell me first', detail: 'Beluga downloads it, then tells you in the sidebar.' },
  { value: 'off', label: 'Only when I check', detail: 'Beluga looks only when you click Check Now.' },
];

/** Check Now, and what's happening (or when Beluga last looked). */
function CheckRow({ label }: { label: string }) {
  const { state } = useUpdates();
  const busy = state.phase === 'checking' || state.phase === 'downloading' || state.phase === 'installing';
  const status = statusLine(state);
  return (
    <Row label={label} detail={`${status ? `${status} · ` : ''}Last checked: ${lastCheckedLabel(state.lastCheck)}`}>
      {state.available ? (
        <Button size="small" onClick={openUpdateSheet}>
          Show Update…
        </Button>
      ) : null}
      <Button size="small" onClick={() => void checkForUpdates()} disabled={busy}>
        Check Now
      </Button>
    </Row>
  );
}

/** Settings › General › Updates. */
export function UpdateSettingsGroup() {
  const { state } = useUpdates();
  return (
    <Group title="Updates">
      <Row label="New versions" detail={MODES.find((m) => m.value === state.mode)?.detail}>
        <Select<UpdateMode> label="New versions" value={state.mode} onChange={(mode) => void setUpdateMode(mode)} options={MODES.map(({ value, label }) => ({ value, label }))} />
      </Row>
      <CheckRow label={`Beluga ${state.current}`} />
    </Group>
  );
}

/** Settings › About: the same Check Now. */
export function UpdateAboutRow() {
  return <CheckRow label="Updates" />;
}
