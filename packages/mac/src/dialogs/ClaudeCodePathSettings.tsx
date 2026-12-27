import { useApi, useApp } from '../lib/beluga.js';
import { Group, Row, Switch } from './settings-controls.js';

/**
 * Settings › Advanced › Claude Code (#891): run the claude you installed yourself instead of the
 * ~300 MB copy Beluga downloads. Off until you turn it on; the daemon checks it starts first
 * (agent/claude-code-path.ts) and says why when it doesn't.
 */
export function ClaudeCodePathSettings() {
  const api = useApi();
  const on = useApp((st) => st.prefs.claudeFromPath);
  return (
    <Group title="Claude Code">
      <Row label="Use Claude Code from PATH" detail="Run the claude you installed, not Beluga’s copy. If it doesn’t start, Beluga’s copy runs.">
        <Switch label="Use Claude Code from PATH" on={on} onChange={(v) => void api.session.setPrefs({ claudeFromPath: v })} />
      </Row>
    </Group>
  );
}
