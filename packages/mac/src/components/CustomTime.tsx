import { useId } from 'react';
import { type CustomTime, TIME_UNITS, customMoment, momentAt, once, whenLabel } from '../chat/schedule-model.js';
import { TextInput } from './FormSheet.js';
import { Select } from './Select.js';
import { cx } from './ui.js';
import s from './custom-time.module.css';

const UNITS = TIME_UNITS.map((value) => ({ value, label: value }));

/**
 * A time of your own, in Schedule a Message and in Remind Me Later › Custom…: at a date and
 * time, or in an amount of time from when you press the button. A radio says which one applies, and
 * changing the other picks it. The line under them says the time it makes, or what's wrong.
 */
export function CustomTimeFields({ value, onChange, autoFocus }: { readonly value: CustomTime; readonly onChange: (next: CustomTime) => void; readonly autoFocus?: boolean }) {
  const group = useId();
  const now = Date.now();
  const moment = customMoment(value);
  const at = moment && momentAt(moment, now);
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
        {at === undefined ? WRONG[value.by] : whenLabel(once(at), now)}
      </div>
    </div>
  );
}

const WRONG: Record<CustomTime['by'], string> = {
  at: 'Pick a date and time that is still ahead',
  in: 'Enter a number above zero, up to a year ahead (whole days)',
};
