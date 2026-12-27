import { THREAD_LIMITS_DEFAULT, THREAD_LIMIT_ROWS, type ThreadLimits } from '@beluga/shared/threads.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Group, Row, Select, Switch } from './settings-controls.js';

/** Settings › Agent: whether a chat that must change files takes a worktree at once, or asks first. */
export function ChangeFilesRow() {
  const api = useApi();
  const move = useApp((st) => st.prefs.moveToWorktree ?? 'auto');
  return (
    <Row label="When a chat needs to change files" detail="It moves to a new worktree of the project.">
      <Select
        label="When a chat needs to change files"
        value={move}
        onChange={(v) => void api.session.setPrefs({ moveToWorktree: v === 'ask' ? 'ask' : 'auto' })}
        options={[
          { value: 'auto', label: 'Right away' },
          { value: 'ask', label: 'Ask me first' },
        ]}
      />
    </Row>
  );
}

/** Settings › Agent: whether your agents' runs get the thread tools. Off, the next run has none. */
export function StartThreadsRow() {
  const api = useApi();
  const on = useApp((st) => st.prefs.agentThreads ?? false);
  return (
    <Row label="Let your agents start threads" detail="Child chats, each with its own agent, for big jobs at the same time.">
      <Switch label="Agent threads" on={on} onChange={(v) => void api.session.setPrefs({ agentThreads: v })} />
    </Row>
  );
}

/** Settings › Advanced › Limits › Thread limits: how far your agents' threads go. The next thread_start reads them. */
export function ThreadLimitsSettings() {
  const api = useApi();
  const limits = useApp((st) => st.prefs.threadLimits ?? THREAD_LIMITS_DEFAULT);
  const set = (key: keyof ThreadLimits, value: number): void => void api.session.setPrefs({ threadLimits: { ...limits, [key]: value } });
  return (
    <Group title="Thread limits">
      {THREAD_LIMIT_ROWS.map(({ key, label, detail, presets }) => {
        // A number set in settings.json by hand still shows as itself.
        const values = presets.includes(limits[key]) ? presets : [...presets, limits[key]].sort((a, b) => a - b);
        return (
          <Row key={key} label={label} detail={detail}>
            <Select label={label} value={String(limits[key])} onChange={(v) => set(key, Number(v))} options={values.map((n) => ({ value: String(n), label: String(n) }))} />
          </Row>
        );
      })}
    </Group>
  );
}
