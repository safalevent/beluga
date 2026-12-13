import { useState } from 'react';
import type { ScheduleTrigger, Trigger } from '@beluga/core/sentinel/model.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { CustomTimeFields } from '../components/CustomTime.js';
import { Field, FormSheet, TextArea } from '../components/FormSheet.js';
import { Segmented } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { ScheduleControls } from '../sentinel/SentinelCards.js';
import { useSentinelActions } from '../sentinel/use-sentinel.js';
import { type Moment, customMoment, customTime, momentAt, once, scheduleDraft } from './schedule-model.js';
import s from '../sentinel/sentinel.module.css';

/**
 * Make a schedule from a chat (BLG-400): the message box's Schedule mode › When › Custom… (BLG-1023),
 * for what its presets don't cover. The message, then when: once (at a moment, or in an amount of
 * time; it starts at the time the message said, else an hour from now) or repeating. It makes a
 * sentinel with one chat step to this chat. You made it by hand, so it starts on (an agent's starts
 * paused).
 */

type When = 'repeat' | 'once';

const WHEN: ReadonlyArray<{ readonly value: When; readonly label: string }> = [
  { value: 'once', label: 'Once' },
  { value: 'repeat', label: 'Repeats' },
];
const FIRST_SCHEDULE: ScheduleTrigger = { kind: 'schedule', every: 'day', at: '09:00', missed: 'catch-up' };
/** Wide enough for the schedule's How often choices on one line. */
const SHEET_WIDTH = 680;

interface ScheduleSheetProps {
  readonly channel: string;
  readonly prompt?: string;
  readonly moment?: Moment;
  /** Once it's made (the message box clears the words it took). */
  readonly onMade?: () => void;
  readonly close: () => void;
}

export function ScheduleSheet({ channel, prompt: first = '', moment, onMade, close }: ScheduleSheetProps) {
  const a = useSentinelActions();
  const self = useApp((st) => st.selfId);
  const projectId = useApp((st) => (channel.startsWith('ws:') ? findWorkspace(st.projects, channel.slice(3))?.projectId : undefined));
  const [when, setWhen] = useState<When>('once');
  const [schedule, setSchedule] = useState<ScheduleTrigger>(FIRST_SCHEDULE);
  const [time, setTime] = useState(() => customTime(Date.now(), moment));
  const [prompt, setPrompt] = useState(first);
  /** When it sends, from now: none while the time isn't one ahead. */
  const trigger = (): Trigger | undefined => {
    if (when === 'repeat') return schedule;
    const picked = customMoment(time);
    const at = picked && momentAt(picked, Date.now());
    return at === undefined ? undefined : once(at);
  };
  const ready = Boolean(prompt.trim()) && trigger() !== undefined;

  const make = async (): Promise<void | string> => {
    const picked = trigger();
    // It was ahead when the sheet last drew, and went by since.
    if (!picked) return 'That time has gone by. Pick one that is still ahead.';
    // A refusal throws: the sheet shows its words and stays open.
    const made = await a.create(scheduleDraft({ trigger: picked, prompt, ref: `${self}/${channel}`, ...(projectId ? { projectId } : {}) }));
    await a.api.pause(made.id, false);
    onMade?.();
    close();
  };

  return (
    <FormSheet title="Schedule a Message" intro="Sends a message into this chat later, or again and again." icon="clock" submitLabel="Schedule" canSubmit={ready} onSubmit={make} onCancel={close} width={SHEET_WIDTH}>
      <Field label="Message">
        <TextArea aria-label="Message" autoFocus={!first} rows={3} placeholder="What to send into this chat" value={prompt} onChange={setPrompt} />
      </Field>
      <Field label="When">
        <div className={s.controls}>
          <div className={s.every}>
            <Segmented radio label="When" value={when} onChange={setWhen} options={WHEN} />
          </div>
          {when === 'repeat' ? <ScheduleControls t={schedule} set={setSchedule} /> : null}
          {when === 'once' ? <CustomTimeFields value={time} onChange={setTime} /> : null}
        </div>
      </Field>
    </FormSheet>
  );
}
