import { useEffect, useState } from 'react';
import { AUTO_COMPACT_MAX, AUTO_COMPACT_MIN, clampThreshold } from '@beluga/shared/context-usage.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Group, Row, Switch } from './settings-controls.js';
import s from './settings.module.css';

/**
 * Settings › Advanced › Limits › Context: compacting on its own when a conversation is nearly
 * full (Claude summarizes its working memory and keeps going; the chat stays on screen).
 */
export function ContextSettings() {
  const api = useApi();
  const p = useApp((st) => st.prefs);
  const saved = clampThreshold(p.autoCompactAt);
  // The slider moves freely; the setting is saved when you let go.
  const [at, setAt] = useState(saved);
  useEffect(() => setAt(saved), [saved]);
  const commit = (): void => {
    if (at !== saved) void api.session.setPrefs({ autoCompactAt: at });
  };
  return (
    <Group title="Context">
      <Row
        label="Auto-compact when the context is nearly full"
        detail={p.autoCompact ? 'Between turns, your agent summarizes and carries on.' : 'Your agent still compacts right at the limit.'}
      >
        <Switch label="Auto-compact" on={p.autoCompact} onChange={(v) => void api.session.setPrefs({ autoCompact: v })} />
      </Row>
      {p.autoCompact ? (
        <Row label="Compact at" detail={`When a conversation is ${at}% full`}>
          <input
            className={s.slider}
            type="range"
            aria-label="Compact at"
            min={AUTO_COMPACT_MIN}
            max={AUTO_COMPACT_MAX}
            step={1}
            value={at}
            onChange={(e) => setAt(Number(e.target.value))}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
          />
        </Row>
      ) : null}
    </Group>
  );
}
