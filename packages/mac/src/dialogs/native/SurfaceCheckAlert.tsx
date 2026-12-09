import { useState } from 'react';
import { Alert, Checkbox } from '../../components/Alert.js';
import { useBeluga } from '../../lib/beluga.js';
import { copyText } from '../../lib/copy.js';
import { setPrefs } from '../../lib/prefs.js';
import type { NativeSheet } from '../../lib/sheets.js';

/** Surface check (lib/link-check.ts): a program clicked in the chat, before it's shown in its folder. Or copy its path instead. */
export function SurfaceCheckAlert({ sheet, close }: { sheet: Extract<NativeSheet, { kind: 'surface_check' }>; close: () => void }) {
  const { client } = useBeluga();
  const [skip, setSkip] = useState(false);
  const url = sheet.what === 'url';
  // Either choice answers the check, so either one keeps "Don't ask again" (the same switch as Settings › General).
  const done = (): void => {
    if (skip) setPrefs({ linkCheck: false });
    close();
  };
  return (
    <Alert
      icon="external"
      tone="info"
      title="Surface check"
      message={<code>{sheet.target}</code>}
      confirm={{ label: sheet.openLabel, onClick: () => (done(), sheet.open()) }}
      alternative={{
        label: url ? 'Copy URL' : 'Copy Path',
        onClick: () => {
          done();
          void copyText(sheet.target).then(() => client.store.dispatch({ type: 'toast', text: url ? 'Copied the link' : 'Copied the path', level: 'success' }));
        },
      }}
      onCancel={close}
    >
      <Checkbox checked={skip} onChange={setSkip} label="Don’t ask again" />
    </Alert>
  );
}
