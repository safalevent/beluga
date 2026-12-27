import { useEffect, useState } from 'react';
import { Button } from '../components/ui.js';
import { LOCALES, type LanguagePref, languagePref, setLanguage } from '../i18n/index.js';
import { useApi, useApp } from '../lib/beluga.js';
import { inApp, webServed } from '../lib/boot.js';
import { cmdReturn, returnName } from '../lib/os-words.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { openSheet } from '../lib/sheets.js';
import { EarningsRow } from './EarningsSettings.js';
import { TelemetrySettingsGroup } from './TelemetrySettings.js';
import { UpdateSettingsGroup } from './UpdateSettings.js';
import { Group, Row, Select, Switch } from './settings-controls.js';

/** Start Beluga when you sign in: the app's own switch (packages/mac/src-tauri/src/sign_in.rs), shown only in the app. */
function SignInRow() {
  const [on, setOn] = useState<boolean>();
  useEffect(() => {
    if (!inApp()) return;
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<boolean>('start_at_sign_in').then(setOn)).catch(() => undefined);
  }, []);
  if (on === undefined) return null;
  const change = (v: boolean): void => {
    setOn(v);
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke('set_start_at_sign_in', { on: v })).catch(() => setOn(!v));
  };
  return (
    <Row label="Start Beluga when I sign in" detail="It starts without its window, so plans go on.">
      <Switch label="Start Beluga when I sign in" on={on} onChange={change} />
    </Row>
  );
}

/** Settings › General: the app itself, and how you write in it. */
export function GeneralPane() {
  const api = useApi();
  const suggest = useApp((st) => st.prefs.promptSuggestions);
  const prefs = usePrefs();
  return (
    <>
      <Group>
        <Row label="Language" detail="Beluga reloads to switch.">
          <Select<LanguagePref> label="Language" value={languagePref()} options={LOCALES} onChange={setLanguage} />
        </Row>
        <SignInRow />
        <EarningsRow />
        <Row label="Import conversations" detail="From Claude Code, Codex, Gemini CLI, claude.ai, ChatGPT and Gemini.">
          <Button size="small" icon="download" onClick={() => openSheet({ kind: 'import_conversation' })}>
            Import…
          </Button>
        </Row>
      </Group>
      <Group title="Writing">
        <Row label="Send with" detail={prefs.sendWith === 'enter' ? 'Shift+Return makes a new line.' : 'Return makes a new line.'}>
          <Select
            label="Send with"
            value={prefs.sendWith}
            onChange={(v) => setPrefs({ sendWith: v })}
            options={[
              { value: 'enter', label: returnName() },
              { value: 'cmd-enter', label: cmdReturn(' ') },
            ]}
          />
        </Row>
        <Row label="Send during a turn" detail="Queue waits for the turn to finish. Steer sends to the current turn.">
          <Select
            label="Send during a turn"
            value={prefs.sendDuringTurn}
            onChange={(v) => setPrefs({ sendDuringTurn: v })}
            options={[
              { value: 'queue', label: 'Queue' },
              { value: 'steer', label: 'Steer' },
            ]}
          />
        </Row>
        <Row label="Suggest your next message" detail="Tab writes it. Each suggestion counts toward your usage.">
          <Switch label="Suggest your next message" on={suggest} onChange={(v) => void api.session.setPrefs({ promptSuggestions: v })} />
        </Row>
      </Group>
      {/* A browser runs the build its server serves: the server's Beluga updates, not the page. */}
      {webServed() ? null : <UpdateSettingsGroup />}
      <TelemetrySettingsGroup />
    </>
  );
}
