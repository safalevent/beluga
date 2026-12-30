import { useState } from 'react';
import { CALENDAR_BEFORE, CALENDAR_VARIABLE, type CalendarTrigger, type LinearTrigger, MAIL_INFO, MAIL_PROVIDERS, MAIL_VARIABLE, type MailTrigger, SECRET_NAME } from '@beluga/core/sentinel/triggers/kinds.js';
import type { Trigger } from '@beluga/core/sentinel/model.js';
import { Checkbox, TextInput } from '../components/FormSheet.js';
import { Select } from '../components/Select.js';
import { useDraft } from './use-draft.js';
import s from './sentinel.module.css';

/** What a trigger that reads an account of yours needs said: Linear, mail, a calendar. A secret is only ever named here. */

type Set = (t: Trigger) => void;

/** A field that may stay empty: what it says is kept trimmed, and nothing at all when it is empty. */
function Words({ label, name, value, placeholder, onSave }: { label: string; name: string; value: string | undefined; placeholder: string; onSave: (v: string | undefined) => void }) {
  const draft = useDraft(value ?? '', (v) => v.trim() !== (value ?? '') && onSave(v.trim() || undefined));
  return (
    <div className={s.controlRow}>
      <span className={s.controlLabel}>{label}</span>
      <TextInput className={s.shortField} value={draft.text} onChange={draft.change} onBlur={draft.flush} placeholder={placeholder} aria-label={name} />
    </div>
  );
}

/** The name of the variable that holds a secret. Anything else that is typed or pasted is not kept. */
function SecretName({ label, value, example, what, where, onSave }: { label: string; value: string; example: string; what: string; /** Where to get it. */ where?: string; onSave: (v: string) => void }) {
  const [bad, setBad] = useState(false);
  const draft = useDraft(value.replace(/^\$/, ''), (v) => {
    const next = v.trim() ? `$${v.trim().replace(/^\$/, '')}` : '';
    const ok = !next || SECRET_NAME.test(next);
    setBad(!ok);
    if (ok && next !== value) onSave(next);
  });
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>{label}</span>
        <TextInput className={s.shortField} value={draft.text} onChange={draft.change} onBlur={draft.flush} mono invalid={bad} placeholder={example.slice(1)} aria-label={`The variable that holds ${what}`} />
      </div>
      <p className={s.hint}>{bad ? `Only the variable’s name goes here, in capitals, like ${example.slice(1)}. ` : ''}Keep {what} in Settings › Environment under this name: it never shows here.{where ? ` ${where}` : ''}</p>
    </>
  );
}

export function LinearFields({ t, set }: { t: LinearTrigger; set: Set }) {
  return (
    <>
      <Words label="Team" name="The team’s key in Linear" value={t.team} placeholder="Every team, or ENG" onSave={(team) => set(without(t, 'team', team))} />
      {t.what === 'state' ? <Words label="State" name="The state it moves to" value={t.state} placeholder="Any state, or In Review" onSave={(state) => set(without(t, 'state', state))} /> : null}
    </>
  );
}

export function MailFields({ t, set }: { t: MailTrigger; set: Set }) {
  const other = t.provider === 'other';
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Account</span>
        <Select
          label="Where the mail is"
          size="small"
          value={t.provider}
          options={MAIL_PROVIDERS.map((p) => ({ value: p, label: p === 'other' ? 'Another server' : MAIL_INFO[p].label, ...(p === 'other' ? { description: 'Any IMAP server that takes a password. Outlook doesn’t any more' } : {}) }))}
          onChange={(provider) => {
            const { host: _h, port: _p, ...rest } = t;
            set({ ...rest, provider });
          }}
        />
      </div>
      {other ? (
        <Words
          label="Server"
          name="The IMAP server"
          value={t.host && t.port ? `${t.host}:${t.port}` : t.host}
          placeholder="imap.example.com"
          onSave={(v) => {
            const m = /^(?:imaps?:\/\/)?([A-Za-z0-9.-]{1,253})(?::(\d{1,5}))?$/.exec(v ?? '');
            const { host: _h, port: _p, ...rest } = t;
            if (!v || m) set({ ...rest, ...(m ? { host: m[1]! } : {}), ...(m?.[2] && Number(m[2]) <= 65_535 ? { port: Number(m[2]) } : {}) });
          }}
        />
      ) : null}
      <Words label="Address" name="The mail address" value={t.user} placeholder="you@example.com" onSave={(user) => set({ ...t, user: user ?? '' })} />
      <SecretName label="Password in" value={t.password} example={MAIL_VARIABLE} what="the app password" {...(t.provider === 'other' ? {} : { where: `Make one at ${MAIL_INFO[t.provider].make}.` })} onSave={(password) => set({ ...t, password })} />
      <Words label="From" name="Only mail from" value={t.from} placeholder="Anyone" onSave={(from) => set(without(t, 'from', from))} />
      <Words label="Subject has" name="Only mail with this in the subject" value={t.subject} placeholder="Anything" onSave={(subject) => set(without(t, 'subject', subject))} />
      <Words label="Folder" name="The mail folder" value={t.folder} placeholder="INBOX" onSave={(folder) => set(without(t, 'folder', folder))} />
    </>
  );
}

const BEFORE = [0, 2, 5, 10, 15, 30, 60] as const;

export function CalendarFields({ t, set }: { t: CalendarTrigger; set: Set }) {
  const before = t.before ?? CALENDAR_BEFORE;
  const choices = (BEFORE as readonly number[]).includes(before) ? BEFORE : [...BEFORE, before].sort((a, b) => a - b);
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Starts</span>
        <Select label="How long before the event" size="small" value={String(before)} options={choices.map((n) => ({ value: String(n), label: n === 0 ? 'When it begins' : n === 60 ? 'An hour before' : `${n} minutes before` }))} onChange={(v) => set({ ...t, before: Number(v) })} />
      </div>
      <SecretName label="Address in" value={t.url} example={CALENDAR_VARIABLE} what="the calendar’s private iCal address" where="Google: Settings › your calendar › Secret address in iCal format. Outlook: Settings › Shared calendars › Publish. iCloud: share the calendar as a public one." onSave={(url) => set({ ...t, url })} />
      <Words label="Title has" name="Only events with this in the title" value={t.match} placeholder="Anything" onSave={(match) => set(without(t, 'match', match))} />
      <Checkbox checked={Boolean(t.allDay)} onChange={(allDay) => set({ ...t, allDay })} label="All-day events too" detail="Counted from midnight" />
    </>
  );
}

/** The trigger with a field set, or without it. */
function without<T extends object, K extends keyof T>(t: T, key: K, value: T[K] | undefined): T {
  const { [key]: _was, ...rest } = t;
  return (value === undefined ? rest : { ...rest, [key]: value }) as T;
}
