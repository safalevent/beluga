import type { LowPower } from '@beluga/shared/settings-schema.js';
import { useDocTheme } from '../components/markdown/use-doc-theme.js';
import { cx } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { webServed } from '../lib/boot.js';
import { yourComputer } from '../lib/os-words.js';
import { ACCENTS, type Accent, setPrefs, useChosenPrefs } from '../lib/prefs.js';
import { keyPlatform } from '../lib/shortcuts-model.js';
import { shortcutKeys } from '../lib/shortcuts.js';
import { themeFor } from '../lib/themes.js';
import { ThemeGroups } from './ThemePicker.js';
import { Group, Row, Select, Switch } from './settings-controls.js';
import s from './settings.module.css';

const LOW_POWER_OPTIONS: ReadonlyArray<{ value: LowPower; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'battery', label: 'On battery' },
  { value: 'always', label: 'Always' },
];

/** Settings › Appearance › Theme: the window's colours, text, motion and power. */
export function AppearancePane() {
  const prefs = useChosenPrefs();
  const api = useApi();
  const lowPower = useApp((st) => st.prefs.lowPower ?? 'off');
  const awake = useApp((st) => st.prefs.awakeWhileWorking ?? true);
  const saving = useApp((st) => st.powerSaving);
  const savingNote = saving ? 'Off while Low Power mode saves power.' : undefined;
  const theme = themeFor(useDocTheme(), prefs);
  const themeAccent = theme.accent !== undefined;
  return (
    <>
      <Group>
        <Row label="Appearance" {...(prefs.appearance === 'system' ? { detail: 'Your light theme by day, your dark theme at night.' } : {})}>
          <Select
            label="Appearance"
            value={prefs.appearance}
            onChange={(v) => setPrefs({ appearance: v })}
            options={[
              { value: 'system', label: 'Match the system' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </Row>
        <Row label="Accent" detail={`The first one follows ${yourComputer()}.`}>
          <div className={s.swatches}>
            {(Object.keys(ACCENTS) as Accent[]).filter((a) => a !== 'theme' || themeAccent || prefs.accent === 'theme').map((a) => (
              <button key={a} type="button" aria-label={a === 'theme' ? `${theme.name}’s own` : a} {...(a === 'theme' ? { title: `${theme.name}’s own` } : {})} aria-pressed={prefs.accent === a} className={cx(s.swatch, prefs.accent === a && s.swatchOn)} style={{ background: a === 'system' ? 'conic-gradient(#3b82f6, #8b5cf6, #e11d48, #d97706, #059669, #3b82f6)' : ACCENTS[a] }} onClick={() => setPrefs({ accent: a })} />
            ))}
          </div>
        </Row>
        <Row label="Style" {...(prefs.look === 'macos' ? { detail: 'Round buttons and floating glass panes.' } : {})}>
          <Select
            label="Style"
            value={prefs.look}
            onChange={(v) => setPrefs({ look: v })}
            options={[
              { value: 'beluga', label: 'Beluga' },
              { value: 'macos', label: 'macOS' },
            ]}
          />
        </Row>
        <Row label="Text size" detail={`${prefs.textSize} pt · ${[shortcutKeys('zoom-in'), shortcutKeys('zoom-out')].filter(Boolean).join(' and ') || 'View menu'}`}>
          <input className={s.slider} type="range" min={11} max={17} step={1} value={prefs.textSize} onChange={(e) => setPrefs({ textSize: Number(e.target.value) })} />
        </Row>
      </Group>
      <ThemeGroups />
      <Group title="Motion and power">
        <Row label="Reduce motion" {...(savingNote ? { detail: savingNote } : {})}>
          <Switch label="Reduce motion" on={prefs.reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} />
        </Row>
        {keyPlatform() === 'mac' && !webServed() && (
          <Row label="Reduce transparency" detail={savingNote ?? 'A solid sidebar, with no blur.'}>
            <Switch label="Reduce transparency" on={prefs.reduceTransparency} onChange={(v) => setPrefs({ reduceTransparency: v })} />
          </Row>
        )}
        <Row label="Low Power mode" detail={saving ? 'Saving power now.' : 'Less motion and fewer background checks.'}>
          <Select label="Low Power mode" value={lowPower} onChange={(v) => void api.session.setPrefs({ lowPower: v })} options={LOW_POWER_OPTIONS.map((o) => ({ ...o }))} />
        </Row>
        <Row label="Stay awake while agents work" detail="The display still turns off.">
          <Switch label="Stay awake while agents work" on={awake} onChange={(v) => void api.session.setPrefs({ awakeWhileWorking: v })} />
        </Row>
      </Group>
    </>
  );
}
