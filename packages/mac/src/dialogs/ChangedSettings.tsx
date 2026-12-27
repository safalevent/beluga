import { useState } from 'react';
import { Button } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { setPrefs, useChosenPrefs } from '../lib/prefs.js';
import type { Settings } from '@beluga/shared/settings-schema.js';
import { type ChangedSetting, changedSettings } from './changed-settings.js';
import { CHANGED_GROUP } from './settings-index.js';
import { Group, Row } from './settings-controls.js';

/** Settings › Advanced › Changed by you: your own choices for what Beluga decides by itself now. None: no group. */
export function ChangedSettings() {
  const api = useApi();
  const daemon = useApp((st) => st.prefs);
  const local = useChosenPrefs();
  // The rows stay while the pane is open, so a click can be undone.
  const [undo, setUndo] = useState<Readonly<Record<string, () => void>>>({});
  const [first] = useState(() => changedSettings(daemon, local));
  const now = changedSettings(daemon, local);
  const rows = [...first, ...now.filter((c) => !first.some((f) => f.label === c.label))];
  if (!rows.length) return null;
  const reset = (c: ChangedSetting): void => {
    const pick = <T extends object>(from: T, keys: object): Partial<T> => Object.fromEntries(Object.keys(keys).map((k) => [k, from[k as keyof T]])) as Partial<T>;
    const { daemon: d, local: l } = c;
    if (d) {
      const before = pick(daemon as Settings, d);
      void api.session.setPrefs(d);
      setUndo({ ...undo, [c.label]: () => void api.session.setPrefs(before) });
    } else if (l) {
      const before = pick(local, l);
      setPrefs(l);
      setUndo({ ...undo, [c.label]: () => setPrefs(before) });
    }
  };
  return (
    <Group title={CHANGED_GROUP}>
      {rows.map((c) => {
        const live = now.find((n) => n.label === c.label);
        return (
          <Row key={c.label} label={c.label} detail={live ? live.now : 'Beluga’s default'}>
            {live ? (
              <Button size="small" onClick={() => reset(live)}>
                Use Default
              </Button>
            ) : undo[c.label] ? (
              <Button size="small" variant="quiet" onClick={undo[c.label]}>
                Undo
              </Button>
            ) : null}
          </Row>
        );
      })}
    </Group>
  );
}
