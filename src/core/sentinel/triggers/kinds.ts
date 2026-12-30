/**
 * The event kinds that read an account of yours: Linear, mail and a calendar (docs/sentinel.md §1).
 * Their shapes, the sentence each shows, and what each needs. A secret is only ever named, as a
 * $VARIABLE; its value is read where the trigger looks. Browser-safe: types and pure functions.
 */

export const LINEAR_EVENTS = ['assigned', 'mentioned', 'new-issue', 'state'] as const;

/** Linear, with the key the project's board syncs with, else $LINEAR_API_KEY. */
export interface LinearTrigger {
  readonly kind: 'linear';
  readonly what: (typeof LINEAR_EVENTS)[number];
  /** A team's key ("ENG"); none: every team you can see. */
  readonly team?: string;
  /** For `state`: the state it moves to ("In Review"); none: any. */
  readonly state?: string;
}
export const LINEAR_VARIABLE = 'LINEAR_API_KEY';

export const MAIL_PROVIDERS = ['gmail', 'icloud', 'fastmail', 'other'] as const;
export type MailProvider = (typeof MAIL_PROVIDERS)[number];

/** New mail, read over IMAP with an app password. It only reads: nothing is marked as read, moved or deleted. */
export interface MailTrigger {
  readonly kind: 'mail';
  readonly provider: MailProvider;
  /** The address, or the name it signs in with. */
  readonly user: string;
  /** The variable that holds the app password ("$MAIL_PASSWORD"), never the password. */
  readonly password: string;
  /** For `other`: its IMAP server ("imap.example.com"), and the port when it isn't 993. */
  readonly host?: string;
  readonly port?: number;
  /** The folder it watches (INBOX). */
  readonly folder?: string;
  /** Only mail whose sender, or subject, contains this. */
  readonly from?: string;
  readonly subject?: string;
}

/**
 * Where each one's IMAP server is, and where its app password is made. Outlook isn't here: Microsoft
 * turned off passwords over IMAP for its accounts, app passwords too (September 2024).
 */
export const MAIL_INFO: Readonly<Record<Exclude<MailProvider, 'other'>, { readonly label: string; readonly host: string; readonly make: string }>> = {
  gmail: { label: 'Gmail', host: 'imap.gmail.com', make: 'myaccount.google.com/apppasswords (it needs 2-Step Verification)' },
  icloud: { label: 'iCloud Mail', host: 'imap.mail.me.com', make: 'account.apple.com › App-Specific Passwords' },
  fastmail: { label: 'Fastmail', host: 'imap.fastmail.com', make: 'Fastmail › Settings › Privacy & Security › App passwords' },
};
export const mailHost = (t: Pick<MailTrigger, 'provider' | 'host'>): string => (t.provider === 'other' ? (t.host?.trim() ?? '') : (MAIL_INFO[t.provider]?.host ?? ''));
export const MAIL_VARIABLE = '$MAIL_PASSWORD';

/** An event of a calendar starts soon. Its private iCal address is a secret: whoever has it reads the calendar. */
export interface CalendarTrigger {
  readonly kind: 'calendar';
  /** The variable that holds the address ("$CALENDAR_URL"), never the address. */
  readonly url: string;
  /** Minutes before it starts (10). */
  readonly before?: number;
  /** All-day events too: counted from midnight. */
  readonly allDay?: boolean;
  /** Only events whose title contains this. */
  readonly match?: string;
}
export const CALENDAR_BEFORE = 10;
export const CALENDAR_VARIABLE = '$CALENDAR_URL';

/** A variable by name: capitals only, so a pasted password or address never passes for one. */
export const SECRET_NAME = /^\$[A-Z][A-Z0-9_]{2,127}$/;
/** "$MAIL_PASSWORD" → "MAIL_PASSWORD"; undefined: none is named. */
export const secretName = (v: string | undefined): string | undefined => (v && SECRET_NAME.test(v) ? v.slice(1) : undefined);

type AccountTrigger = LinearTrigger | MailTrigger | CalendarTrigger;

/** The variables one of these reads with, by name. */
export function triggerVariables(t: { readonly kind: string }): string[] {
  const a = t as AccountTrigger;
  if (a.kind === 'linear') return [LINEAR_VARIABLE];
  const name = a.kind === 'mail' ? secretName(a.password) : a.kind === 'calendar' ? secretName(a.url) : undefined;
  return name ? [name] : [];
}

const cut = (text: string): string => (text.length > 60 ? `${text.slice(0, 59)}…` : text);

/** When one of these runs, in one sentence. */
export function accountSentence(t: AccountTrigger): string {
  switch (t.kind) {
    case 'linear': {
      const where = `in Linear${t.team?.trim() ? ` (${t.team.trim()})` : ''}`;
      if (t.what === 'assigned') return `When an issue is assigned to you ${where}`;
      if (t.what === 'mentioned') return `When someone mentions you ${where}`;
      if (t.what === 'state') return `When an issue moves to ${t.state?.trim() ? `“${t.state.trim()}”` : 'another state'} ${where}`;
      return `When an issue opens ${where}`;
    }
    case 'mail': {
      const from = t.from?.trim() ? ` from “${cut(t.from.trim())}”` : '';
      const subject = t.subject?.trim() ? ` with “${cut(t.subject.trim())}” in the subject` : '';
      return `When new mail comes in${from}${subject}`;
    }
    case 'calendar': {
      const n = t.before ?? CALENDAR_BEFORE;
      const what = t.match?.trim() ? `an event with “${cut(t.match.trim())}” in its title` : 'an event in your calendar';
      return n === 0 ? `When ${what} starts` : `${n === 1 ? 'A minute' : `${n} minutes`} before ${what}`;
    }
  }
}
