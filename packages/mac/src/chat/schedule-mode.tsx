import { useEffect, useState, type ReactNode } from 'react';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Kbd, Tip, cx } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import type { Args } from '@beluga/ipc/api.js';
import { FIRST_PRESET, type SchedulePreset, clockHint, presetHint, presetLabel, presetRepeats, scheduleDraft, schedulePresets, whenLabel, whenWords } from './schedule-model.js';
import { NO_TIME, type TimeDetect, escape as escapeTime, offerTime, pickPreset, scheduleWhen, typed as typedTime } from './schedule-detect.js';
import type { SpokenTime } from './schedule-words.js';
import s from './composer.module.css';

/**
 * The message box as a schedule (BLG-1023): '/schedule', the mode menu's Schedule, or the
 * Info panel's Schedules + turn the box into one. A banner says when it will send, and one When chip
 * (in place of the mode's) picks it. Custom… opens the full sheet, and Schedule makes the sentinel, on.
 * esc, or backspace in an empty box, goes back to an ordinary message.
 *
 * In a schedule, a time at the start of the message ("in 10 minutes …") is its When as soon as you type
 * the Space after it (BLG-1267): the words turn into a clock chip and aren't sent. Esc gives them back
 * (the When is the preset again, the box stays a schedule); a preset picked does the same. Which
 * words are the When: schedule-detect.ts. An ordinary message that starts with a time only offers
 * it (BLG-1376): a banner, Tab takes it, esc says no; Enter still sends now.
 */

/** The Info panel's Schedules + asks the box of this chat to turn into a schedule. */
export const SCHEDULE_EVENT = 'beluga:schedule';
export const askToSchedule = (channel: string): void => void document.dispatchEvent(new CustomEvent(SCHEDULE_EVENT, { detail: channel }));

/** The box's time words that are when it sends: a chip with a clock (`pop` grows it in). */
export interface TimeSpan {
  readonly start: number;
  readonly end: number;
  readonly pop?: number;
}

/** The preset picked last, so the next schedule starts there. */
let lastPreset: SchedulePreset = FIRST_PRESET;

export interface ScheduleMode {
  readonly on: boolean;
  enter(): void;
  leave(): void;
  /** Make the schedule from these words → whether it was made (a refusal is a toast, only a time makes none; the words stay). */
  schedule(words: string): Promise<boolean>;
  /** The box's words changed (`caret` after the change): a Space right after a time at the start makes it the When. */
  typed(before: string, text: string, caret: number): void;
  /** Esc: gives the time words back, or with none, leaves the schedule. */
  escape(): void;
  readonly banner: ReactNode;
  /** Where the box's time words are, for it to draw them as a chip. */
  readonly span: TimeSpan | undefined;
  readonly chip: ReactNode;
  /** The Schedule button, in place of Send: off until there's a message (a time alone is none). */
  button(send: () => void, sendKeys: string): ReactNode;
  /** The mode menu's way in. */
  readonly item: ActionItem | undefined;
  /** An ordinary message starts with a time: the banner that offers to schedule it (none otherwise). */
  readonly offer: ReactNode;
  /** Tab on the offer: the box becomes a schedule, its time words the When → whether there was one. */
  take(): boolean;
  /** Esc on the offer: not this time → whether there was one. */
  decline(): boolean;
}

export function useScheduleMode({ channel, can, words, clear }: { channel: string; can: boolean; words: () => string; clear: () => void }): ScheduleMode {
  const api = useApi();
  const { client } = useBeluga();
  const self = useApp((st) => st.selfId);
  const projectId = useApp((st) => (channel.startsWith('ws:') ? findWorkspace(st.projects, channel.slice(3))?.projectId : undefined));
  const [inChat, setInChat] = useState<string | undefined>(undefined);
  const [preset, setPresetState] = useState<SchedulePreset>(lastPreset);
  const [detect, setDetect] = useState<TimeDetect>(NO_TIME);
  const [pop, setPop] = useState(0);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const on = can && inChat === channel;
  const now = Date.now();
  const offered = can && !on ? offerTime(words(), now, refused) : undefined;
  // 'This evening' passed while the box waited: tomorrow morning instead.
  const picked = schedulePresets(now).includes(preset) ? preset : FIRST_PRESET;

  const text = on ? words() : '';
  const { trigger, message, said } = scheduleWhen(on ? detect : NO_TIME, text, picked, now);

  const focus = (): void => void document.dispatchEvent(new Event('beluga:focus-composer'));
  const enter = (): void => {
    setInChat(channel);
    setDetect(NO_TIME);
    focus();
  };
  const leave = (): void => {
    setInChat(undefined);
    setDetect(NO_TIME);
  };
  const typed = (before: string, after: string, caret: number): void => {
    const next = typedTime(detect, { before, text: after, caret, scheduling: on, now: Date.now() });
    if (next.held && next.held !== detect.held) setPop((n) => n + 1);
    setDetect(next);
  };
  const take = (): boolean => {
    if (!offered) return false;
    setInChat(channel);
    setDetect({ held: offered.phrase });
    setPop((n) => n + 1);
    focus();
    return true;
  };
  const decline = (): boolean => {
    if (!offered) return false;
    setRefused(offered.phrase);
    return true;
  };
  const escape = (): void => {
    const out = escapeTime(detect);
    if (out.leave) return leave();
    setDetect(out.detect);
  };
  const pick = (p: SchedulePreset): void => {
    lastPreset = p;
    setPresetState(p);
    // A preset picked wins: the time words are only words now.
    setDetect(pickPreset);
    focus();
  };

  useEffect(() => {
    if (!can) return undefined;
    const onAsk = (e: Event): void => {
      if ((e as CustomEvent<string>).detail === channel) enter();
    };
    document.addEventListener(SCHEDULE_EVENT, onAsk);
    return () => document.removeEventListener(SCHEDULE_EVENT, onAsk);
  }, [can, channel]);

  const schedule = async (from: string): Promise<boolean> => {
    const { trigger: at, message: prompt } = scheduleWhen(detect, from, picked, Date.now());
    if (!self || !prompt.trim()) return false;
    try {
      const made = await api.sentinel.create(scheduleDraft({ trigger: at, prompt, ref: `${self}/${channel}`, ...(projectId ? { projectId } : {}) }) as Args<'sentinel.create'>[0]);
      // You made it by hand, so it starts on (an agent's starts paused).
      await api.sentinel.pause(made.id, false);
      toast(client, `Scheduled: sends here ${whenWords(at, Date.now())}`, 'success');
      leave();
      return true;
    } catch (err) {
      toast(client, `Couldn’t schedule it: ${err instanceof Error ? err.message.replace(/^Error: /, '') : String(err)}`, 'error');
      return false;
    }
  };

  /** The full sheet, with the message and the time its words say (when they're the When). */
  const custom = (): void => {
    const { message: rest, said: time } = scheduleWhen(detect, words(), picked, Date.now());
    const prompt = rest.trim();
    // Made there: the words it took leave the box, and the box is a message again.
    openSheet({
      kind: 'schedule',
      channel,
      ...(prompt ? { prompt } : {}),
      ...(time ? { moment: time.moment } : {}),
      onMade: () => {
        leave();
        clear();
      },
    });
  };

  const when = whenWords(trigger, now);
  const presets = schedulePresets(now);
  const items: ActionItem[] = [
    ...(said ? [{ label: `“${said.phrase}”`, hint: clockHint(said.at, now), checked: true, onSelect: () => undefined }] : []),
    ...presets.map((p, i) => ({
      label: presetLabel(p, now),
      hint: presetHint(p, now),
      checked: !said && p === picked,
      ...((i === 0 && said) || (i > 0 && presetRepeats(p) && !presetRepeats(presets[i - 1]!)) ? { separate: true } : {}),
      onSelect: () => pick(p),
    })),
    { label: 'Custom…', hint: 'Another time, or how often', icon: 'calendar', separate: true, onSelect: custom },
    { label: 'Send Now Instead', hint: 'An ordinary message', icon: 'send', separate: true, onSelect: leave },
  ];

  const banner = (
    <div className={s.planBanner} role="status">
      <span className={s.planTag}>
        <Icon name="clock" size={11} />
        Schedule
      </span>
      <span className={s.planHint}>{bannerWords(when, message, said)}</span>
      <span className={s.flex} />
      <span className={s.planKeys}>
        <Kbd>esc</Kbd> {said ? 'to keep the words' : 'to leave'}
      </span>
    </div>
  );

  // One chip for the schedule: when it sends (the banner says it's a schedule), its menu all the ways to change that.
  const label = said ? whenLabel(trigger, now) : presetLabel(picked, now);
  const chip = (
    <ActionsDropdown align="start" items={items}>
      <button type="button" className={cx(s.chip, s.chipOn)} aria-label={`When: ${label}`} title="When it sends" data-pop={said ? pop : undefined}>
        <Icon name="clock" size={12} />
        <span className={s.chipLabel}>{label}</span>
        <Icon name="chevronDown" size={9} />
      </button>
    </ActionsDropdown>
  );

  const button = (send: () => void, sendKeys: string): ReactNode => {
    const ready = Boolean(message.trim());
    return (
      <Tip label={`Schedule it: sends here ${when}`} keys={sendKeys}>
        <button type="button" className={cx(s.split, s.answer, ready && s.splitReady)} onClick={send} disabled={!ready} aria-label="Schedule">
          <Icon name="clock" size={12} />
          <span className={s.chipLabel}>Schedule</span>
        </button>
      </Tip>
    );
  };

  const span: TimeSpan | undefined = said ? { ...said.span, pop } : undefined;

  // One of the modes in the box's mode menu, beside Act and the plans.
  const item: ActionItem | undefined = can ? { label: 'Schedule', hint: 'Send it later, or again and again', checked: on, onSelect: enter } : undefined;

  const offer = offered ? (
    <div className={s.planBanner} role="status">
      <span className={s.planTag}>
        <Icon name="clock" size={11} />
        Schedule?
      </span>
      <span className={s.planHint}>“{offered.phrase}” sounds like a time: schedule it for {clockHint(offered.at, now)}?</span>
      <span className={s.flex} />
      <span className={s.planKeys}>
        <Kbd>tab</Kbd> to schedule · <Kbd>esc</Kbd> to hide
      </span>
    </div>
  ) : null;

  return { on, enter, leave, schedule, typed, escape, banner, span, chip, button, item, offer, take, decline };
}

/** The banner: when it sends, and which words of the box are that time. */
function bannerWords(when: string, message: string, said: SpokenTime | undefined): string {
  if (!said) return `Sends this here ${when}, as if you wrote it then`;
  return message ? `Sends this here ${when}: “${said.phrase}” is the time, the rest is the message` : `Sends here ${when}: now write the message`;
}
