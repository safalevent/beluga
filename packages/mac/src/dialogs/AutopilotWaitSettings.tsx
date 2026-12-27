import { AUTOPILOT_WAIT_CHOICES, AUTOPILOT_WAIT_DEFAULT, AUTOPILOT_WAIT_NEVER, autopilotWaitWords } from '@beluga/shared/autopilot-wait.js';
import { STAND_IN_NOTE_LABEL, StandInNoteField, useStandInNote } from '../components/StandInNote.js';
import { Button } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Group, Row, Select } from './settings-controls.js';
import css from '../components/stand-in-note.module.css';

/**
 * Settings › Agent › Autopilot (BLG-998): how long work on Autopilot waits for your answer before
 * your agent carries on without it. Step by Step, Check-ins and plain chats always wait for you.
 */
export function AutopilotWaitSettings() {
  const api = useApi();
  const saved = useApp((st) => st.prefs.autopilotWait ?? AUTOPILOT_WAIT_DEFAULT);
  // A number set in settings.json by hand still shows as itself.
  const values = AUTOPILOT_WAIT_CHOICES.includes(saved) ? AUTOPILOT_WAIT_CHOICES : [...AUTOPILOT_WAIT_CHOICES, saved].sort((a, b) => (a || Infinity) - (b || Infinity));
  const detail =
    saved === AUTOPILOT_WAIT_NEVER
      ? 'Questions and plans wait until you answer.'
      : 'After that, your agent carries on without it. Chats always wait for you.';
  return (
    <Group title="Autopilot">
      <Row label="Wait for your answer" detail={detail}>
        <Select
          label="Wait for your answer"
          value={String(saved)}
          onChange={(v) => void api.session.setPrefs({ autopilotWait: Number(v) })}
          options={values.map((m) => ({ value: String(m), label: m === AUTOPILOT_WAIT_DEFAULT ? `${autopilotWaitWords(m)} (default)` : autopilotWaitWords(m) }))}
        />
      </Row>
      <StandInNote />
    </Group>
  );
}

/** Your instructions for the stand-in, as a Settings row: Add, then the box under it. */
function StandInNote() {
  const note = useStandInNote();
  return (
    <>
      <Row label={STAND_IN_NOTE_LABEL} detail="For Full Autopilot, like “prefer small changes”. It never allows deleting, spending or publishing.">
        {note.shown ? (
          <Button size="small" onClick={note.remove}>
            Remove
          </Button>
        ) : (
          <Button size="small" icon="plus" onClick={note.add}>
            Add instructions
          </Button>
        )}
      </Row>
      {note.shown ? <StandInNoteField note={note} className={css.row} /> : null}
    </>
  );
}
