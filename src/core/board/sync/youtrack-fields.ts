import type { IssueStatus, Priority } from '../model.js';

/**
 * How a YouTrack project's fields stand for the board's. Every project has its own set, with its own
 * names and values, so each is found by its kind and name, and what a project lacks is left out:
 * the state (a state field, "State" or "Stage" first), Priority, Due Date, and story points. A time
 * estimate (a period) isn't points, so it's left alone.
 */

export interface FieldValue {
  readonly name: string;
  readonly isResolved?: boolean;
}

/** A field as a project has it set up. */
export interface ProjectField {
  readonly name: string;
  /** "state[1]", "enum[1]", "date", "integer"… */
  readonly type: string;
  readonly canBeEmpty: boolean;
  /** Moved by its own workflow's events, not by setting a value. */
  readonly machine: boolean;
  /** Its values in use, in the project's order. */
  readonly values: readonly FieldValue[];
}

/** A field on an issue. */
export interface IssueField {
  readonly name?: string;
  readonly $type?: string;
  readonly value?: unknown;
}

export interface FieldSet {
  readonly state?: ProjectField;
  readonly priority?: ProjectField;
  readonly due?: ProjectField;
  readonly points?: ProjectField;
}

const isDue = (name: string): boolean => /^(due[ _-]?date|due|deadline)$/i.test(name.trim());
const isPoints = (name: string): boolean => /^(story[ _-]?points?|points?|estimat(e|ion))$/i.test(name.trim());
const stateRank = (name: string): number => (/^state$/i.test(name) ? 0 : /^(stage|status)$/i.test(name) ? 1 : 2);

export function pickFields(all: readonly ProjectField[]): FieldSet {
  const state = all.filter((f) => f.type.startsWith('state')).sort((a, b) => stateRank(a.name) - stateRank(b.name))[0];
  const priority = all.find((f) => f.type === 'enum[1]' && /^priority$/i.test(f.name));
  const due = all.find((f) => f.type === 'date' && isDue(f.name));
  const points = all.find((f) => (f.type === 'integer' || f.type === 'float') && isPoints(f.name));
  return { ...(state ? { state } : {}), ...(priority ? { priority } : {}), ...(due ? { due } : {}), ...(points ? { points } : {}) };
}

// ---- status

const CANCELED = /cancel|won.?t|reject|declin|duplicate|obsolete|invalid|incomplete|can.?t reproduce/i;

/** A state as the board's status: resolved or not, then its name. */
export function statusFromYouTrack(v: FieldValue | undefined): IssueStatus {
  if (!v) return 'backlog';
  if (v.isResolved) return CANCELED.test(v.name) ? 'canceled' : 'done';
  if (/backlog|submitted|triage|idea|to be discussed/i.test(v.name)) return 'backlog';
  if (/review|\bqa\b|\btest|verif|staging/i.test(v.name)) return 'in_review';
  if (/progress|develop|doing|started|\bactive\b|implement|\bwip\b/i.test(v.name)) return 'in_progress';
  return 'todo';
}

/** Where a status goes when the project has no state of its own for it. */
const NEXT_BEST: Readonly<Partial<Record<IssueStatus, IssueStatus>>> = { backlog: 'todo', todo: 'backlog', in_review: 'in_progress', in_plan: 'in_progress', canceled: 'done' };

/** The project's state for a board status; undefined: it has none that says it. */
export function stateForYouTrack(values: readonly FieldValue[], status: IssueStatus): FieldValue | undefined {
  const want: IssueStatus = status === 'in_plan' ? 'in_review' : status;
  const at = (s: IssueStatus | undefined): FieldValue | undefined => (s ? values.find((v) => statusFromYouTrack(v) === s) : undefined);
  return at(want) ?? at(NEXT_BEST[status]);
}

// ---- priority

export function priorityFromYouTrack(name: string | undefined): Priority {
  const n = (name ?? '').toLowerCase();
  if (/show.?stopper|blocker|critical|urgent|highest/.test(n)) return 'urgent';
  if (/major|high/.test(n)) return 'high';
  if (/normal|medium/.test(n)) return 'medium';
  if (/minor|low|trivial/.test(n)) return 'low';
  return 'none';
}

const FIRST: Readonly<Partial<Record<Priority, RegExp>>> = { urgent: /^(urgent|critical|highest)$/i };

export function priorityForYouTrack(values: readonly FieldValue[], priority: Priority): FieldValue | undefined {
  const same = values.filter((v) => priorityFromYouTrack(v.name) === priority);
  return same.find((v) => FIRST[priority]?.test(v.name)) ?? same[0];
}

// ---- due date: YouTrack keeps midday UTC of the day

export const dueToYouTrack = (day: string): number => Date.parse(`${day}T12:00:00.000Z`);
export const dueFromYouTrack = (at: unknown): string | undefined => (typeof at === 'number' && Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : undefined);

// ---- both ways

export interface FieldChange {
  readonly status?: IssueStatus;
  readonly priority?: Priority;
  readonly due?: string | undefined;
  readonly estimate?: number | undefined;
}

/** The board's fields as an issue's custom fields; what the project has no place for is left out. */
export function customFieldsFor(set: FieldSet, f: FieldChange): IssueField[] {
  const out: IssueField[] = [];
  if (f.status !== undefined && set.state && !set.state.machine) {
    const v = stateForYouTrack(set.state.values, f.status);
    if (v) out.push({ name: set.state.name, $type: 'StateIssueCustomField', value: { name: v.name } });
  }
  if (f.priority !== undefined && set.priority) {
    const v = f.priority === 'none' ? undefined : priorityForYouTrack(set.priority.values, f.priority);
    if (v) out.push({ name: set.priority.name, $type: 'SingleEnumIssueCustomField', value: { name: v.name } });
    else if (f.priority === 'none' && set.priority.canBeEmpty) out.push({ name: set.priority.name, $type: 'SingleEnumIssueCustomField', value: null });
  }
  if ('due' in f && set.due && (f.due || set.due.canBeEmpty)) out.push({ name: set.due.name, $type: 'DateIssueCustomField', value: f.due ? dueToYouTrack(f.due) : null });
  if ('estimate' in f && set.points && (f.estimate || set.points.canBeEmpty)) out.push({ name: set.points.name, $type: 'SimpleIssueCustomField', value: f.estimate ?? null });
  return out;
}

/** An issue's custom fields as the board's. */
export function readFields(fields: readonly IssueField[]): { readonly status: IssueStatus; readonly priority: Priority; readonly due?: string; readonly estimate?: number } {
  const named = (v: unknown): FieldValue | undefined => (v && typeof v === 'object' && typeof (v as FieldValue).name === 'string' ? (v as FieldValue) : undefined);
  const states = fields.filter((f) => /^State(Machine)?IssueCustomField$/.test(f.$type ?? '')).sort((a, b) => stateRank(a.name ?? '') - stateRank(b.name ?? ''));
  const priority = fields.find((f) => f.$type === 'SingleEnumIssueCustomField' && /^priority$/i.test(f.name ?? ''));
  const due = dueFromYouTrack(fields.find((f) => f.$type === 'DateIssueCustomField' && isDue(f.name ?? ''))?.value);
  const points = fields.find((f) => f.$type === 'SimpleIssueCustomField' && isPoints(f.name ?? '') && typeof f.value === 'number')?.value as number | undefined;
  return { status: statusFromYouTrack(named(states[0]?.value)), priority: priorityFromYouTrack(named(priority?.value)?.name), ...(due ? { due } : {}), ...(points && points > 0 ? { estimate: points } : {}) };
}
