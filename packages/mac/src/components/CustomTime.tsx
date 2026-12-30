import { useId, useState } from 'react';
import { type CustomTime, TIME_UNITS, customAt, customTime, once, whenLabel } from '../chat/schedule-model.js';
import { Sheet } from '../dialogs/native/parts.js';
import { TextInput } from './FormSheet.js';
import type { IconName } from './Icon.js';
import { Select } from './Select.js';
import { Button, cx } from './ui.js';
import s from './custom-time.module.css';

const UNITS = TIME_UNITS.map((value) => ({ value, label: value }));

/**
 * A time of your own, in Schedule a Message, Remind Me Later › Custom… and Mute Notifications › Custom…: at a date and
 * time, or in an amount of time from when you press the button. A radio says which one applies, and
 * changing the other picks it. The line under them says the time it makes, or what's wrong. `maxDays`: no further ahead.
 */
export function CustomTimeFields({ value, onChange, autoFocus, maxDays }: { readonly value: CustomTime; readonly onChange: (next: CustomTime) => void; readonly autoFocus?: boolean; readonly maxDays?: number }) {
  const group = useId();
  const now = Date.now();
  const at = customAt(value, now, maxDays);
  const set = (patch: Partial<CustomTime>): void => onChange({ ...value, ...patch });
  // A click in a field picks its row; tabbing through doesn't.
  const row = (by: CustomTime['by']) => ({ className: cx(s.row, value.by !== by && s.off), onPointerDown: () => (value.by === by ? undefined : set({ by })) });
  const invalid = (by: CustomTime['by']): boolean => value.by === by && at === undefined;
  return (
    <div className={s.time} role="radiogroup" aria-label="Time">
      <div {...row('at')}>
        <label className={s.by}>
          <input type="radio" name={group} aria-label="At a date and time" checked={value.by === 'at'} onChange={() => set({ by: 'at' })} />
          At
        </label>
        <TextInput type="datetime-local" className={s.at} aria-label="Date and time" autoFocus={autoFocus && value.by === 'at'} value={value.at} invalid={invalid('at')} aria-invalid={invalid('at')} onChange={(v) => set({ by: 'at', at: v })} />
      </div>
      <div {...row('in')}>
        <label className={s.by}>
          <input type="radio" name={group} aria-label="In an amount of time" checked={value.by === 'in'} onChange={() => set({ by: 'in' })} />
          In
        </label>
        <TextInput type="number" step="any" className={s.amount} aria-label="How many" autoFocus={autoFocus && value.by === 'in'} value={value.amount} invalid={invalid('in')} aria-invalid={invalid('in')} onChange={(v) => set({ by: 'in', amount: v })} />
        <Select label="Minutes, hours or days" value={value.unit} options={UNITS} onChange={(unit) => set({ by: 'in', unit })} />
      </div>
      <div className={cx(s.says, at === undefined && s.wrong)} role="status">
        {at === undefined ? wrongWords(value.by, maxDays) : whenLabel(once(at), now)}
      </div>
    </div>
  );
}

const wrongWords = (by: CustomTime['by'], maxDays?: number): string =>
  by === 'at' ? `Pick a date and time that is still ahead${maxDays === undefined ? '' : `, ${maxDays} days at most`}` : `Enter a number above zero, up to ${maxDays === undefined ? 'a year' : `${maxDays} days`} ahead (whole days)`;

/** The sheet of a menu's Custom…: a time of your own (an hour from when it opens, until you change it), and the button that takes it. */
export function CustomTimeSheet({ title, icon, confirm, maxDays, pick, close }: { readonly title: string; readonly icon: IconName; readonly confirm: string; readonly maxDays?: number; readonly pick: (at: number) => void; readonly close: () => void }) {
  const [time, setTime] = useState(() => customTime(Date.now()));
  const take = (): void => {
    const at = customAt(time, Date.now(), maxDays);
    // Gone by since the sheet last drew: it draws again, and says so.
    if (at === undefined) return setTime({ ...time });
    pick(at);
    close();
  };
  return (
    <Sheet
      title={title}
      icon={icon}
      close={close}
      onReturn={take}
      footer={
        <>
          <Button size="small" onClick={close}>Cancel</Button>
          <Button size="small" variant="primary" disabled={customAt(time, Date.now(), maxDays) === undefined} onClick={take}>
            {confirm}
          </Button>
        </>
      }
    >
      <CustomTimeFields autoFocus value={time} onChange={setTime} {...(maxDays === undefined ? {} : { maxDays })} />
    </Sheet>
  );
}
