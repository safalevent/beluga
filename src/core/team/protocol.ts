import { z } from 'zod';
import { ISSUE_STATUSES, MAX_PROJECT_CONTEXT, SYNC_PROVIDERS } from '../board/model.js';
import { AgentRef } from '../../protocol.js';
import { MAX_STORED_KEY, RecSchema } from '../../plugins/team/shared-store.js';
import { MAX_TEAM_ENV_FILES, MAX_TEAM_ENV_KEYS } from '../../shared/team-env.js';

/**
 * What teammates' Macs say inside the mesh's `team` frame (a Noise link between two friends; see
 * docs/tasks-and-plans.md, "Sharing with friends — phase 3"). Each message rides in a frame
 * `{f, m}` the other side acknowledges (`{ack}`), through the same courier as sharing's.
 *
 * Finding each other:
 * - `repos`: fingerprints of your GitHub projects, keyed for this one friend (fingerprint.ts), so
 *   a friend who doesn't have a repository learns nothing about it.
 * - `invite`: you said yes to teaming up on the repository with that fingerprint (`link`: the id
 *   the two of you will use for it; `project`: your project's name, for their Claude's requests).
 * - `accept`: you said yes to their invite: the team is formed. `decline`: not now. `leave`: you left.
 *
 * The board (board-sync.ts, BLG-222):
 * - `ops`: tasks as the team has them, or only what changed: each field with who set it and when
 *   (`l` Lamport time, `a` author peer id; the later one wins, by l then a), activity to add
 *   (append-only; `drop`: lines its author took back when it folded two quick changes into one),
 *   and how it was born (the first time). A snapshot is the same message with everything.
 * - `digest`: a hash of every field's clock, sent when a link comes up; a different one gets a snapshot.
 *
 * Plans you choose to share (plan-share.ts, BLG-225):
 * - `plan`: a plan's draft (or what was approved) as its owner has it now, with everyone's reviews;
 *   the newest replaces one still waiting. `plan_gone`: no longer shared (or deleted).
 * - `review`: a teammate's comment, approval or suggested changes (the plan's own edit ops).
 *
 * The project's context (context-share.ts, BLG-298):
 * - `context`: About This Project as the sender has it (`by`: who wrote it, `at`: when); the
 *   newest wins on every Mac, and the newest replaces one still waiting.
 *
 * Knocking on a teammate's worktree (knock.ts, BLG-416):
 * - `knock`: you'd like to join the worktree doing this task (`note`: a few words with it).
 * - `knock_answer`: let in as `view` or `contribute` (`ws`: the worktree, shared the friend-share
 *   way), `decline` (not now), or `gone` (no worktree does it any more).
 * - `knock_cancel`: you took your knock back.
 *
 * A teamed project's env (env-share.ts, BLG-1071). Values only ever over a live link, never
 * through the outbox or a mailbox; names, versions and fingerprints may wait there:
 * - `env_state`: every key you have, file by file (`@beluga`: the variables Beluga keeps for the
 *   project), each with an HMAC of its value keyed by this link's id (equal values match, nothing
 *   else can be read from it), its version (`l`, `a`, `at`) and `c` when it changed since.
 * - `env_share`: you shared these keys' values with the team at these versions (names, versions
 *   and this link's fingerprints): a teammate with an older one is asked to Use Them.
 * - `env_ask`: keys your Mac wants (it lacks them, or you chose to use theirs), file by file.
 * - `env_give`: the values of those keys (only ones the ask named), with each one's version.
 * - `env_no`: they said Don't Send.
 *
 * What plugins share on a project (plugins/team, docs/plugins.md; feature `team.plugins`). Only of a
 * plugin its owner said yes to sharing on that project; `of` / `from`: whose it is, as it may be passed on:
 * - `plug_have`: the plugins someone shares there from one of their computers (`dev`), with their versions.
 * - `plug_digest`: what one plugin's data hashes to here; a different one gets `plug_sums` (every
 *   key's version), and that gets `plug_ops`: the values that copy lacks or has older (and, when it is
 *   ahead somewhere, `plug_sums` `back`, for the same the other way). A change goes out as `plug_ops` too.
 * - `plug_live`: a word of the moment (`say`), or where someone is (`here`). Over a live link, never kept.
 * - `plug_tell`: a notification for one person. `plug_ask`: you'd like that plugin from them.
 */

export const hex32 = z.string().regex(/^[0-9a-f]{32}$/);
export const linkId = z.string().regex(/^[\w-]{8,40}$/);
const name = z.string().max(200);

export const peerId = z.string().regex(/^[\w-]{32}$/);
const words = (max: number) => z.string().max(max);
/** A tracker writing a task, as sync does (core/board/sync): `sync:linear`, `sync:jira`, `sync:youtrack` (a Beluga without `team.tracker` gets that one as Beluga's, forOlder below). */
const trackerActorId = z.enum(SYNC_PROVIDERS.map((p) => `sync:${p}`) as [string, ...string[]]);
export const ActorSchema = z.union([
  // A person, or the tracker a task syncs with (additive: an older Mac turned these down, so tasks brought over from Linear never reached it).
  z.object({ kind: z.literal('person'), id: z.union([peerId, trackerActorId]), name: words(80) }),
  // BLG-498: which agent (an older Mac leaves it out: Claude; a bad one is dropped, not the line).
  z.object({ kind: z.literal('claude'), owner: peerId, ownerName: words(80), agent: AgentRef.optional().catch(undefined), external: z.object({ id: words(80), name: words(80) }).optional().catch(undefined), for: z.object({ id: peerId, name: words(64) }).optional().catch(undefined) }),
  z.object({ kind: z.literal('beluga') }),
]);
export const AssigneeSchema = z.union([z.object({ kind: z.literal('person'), id: peerId, name: words(80) }), z.object({ kind: z.literal('claude'), owner: peerId, ownerName: words(80) })]);
const ACT_KINDS = ['created', 'title', 'status', 'priority', 'assignee', 'labels', 'estimate', 'due', 'parent', 'relation', 'brief', 'comment', 'note', 'worktree', 'pr', 'proof', 'project', 'plan', 'link'] as const;
export const ActivitySchema = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  at: z.number().int().min(0),
  by: ActorSchema,
  kind: z.enum(ACT_KINDS),
  text: words(2000),
  body: words(8000).optional(),
  assignee: AssigneeSchema.nullable().optional(),
  was: words(400).optional(),
  now: words(400).optional(),
});
export const taskId = z.string().regex(/^[\w-]{1,40}$/);
/** Task versions in one `sums` frame, and parts in one round (a board of up to 100,000 tasks). */
export const SUMS_PER_PART = 2000;
export const MAX_SUM_PARTS = 50;
export const knockId = z.string().regex(/^[\w-]{8,40}$/);
export const FieldSchema = z.object({ v: z.unknown(), l: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), a: peerId });
export const TaskDelta = z.object({
  id: taskId,
  fields: z.record(z.string().regex(/^[\w.-]{1,60}$/), FieldSchema),
  acts: z.array(ActivitySchema).max(200),
  drop: z.array(z.string().max(40)).max(200).optional(),
  born: z.object({ at: z.number().int().min(0), by: ActorSchema, origin: z.enum(['manual', 'worktree', 'claude', 'plan', 'sync', 'github']) }).optional(),
});
export type TaskDelta = z.infer<typeof TaskDelta>;

/** What each synced field may hold (anything else is ignored). `null` is "none". */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ids = z.array(taskId).max(100);
export const FIELD_VALUES: Readonly<Record<string, z.ZodType>> = {
  title: z.string().min(1).max(200),
  number: z.number().int().positive().max(1_000_000_000),
  status: z.enum(ISSUE_STATUSES),
  priority: z.enum(['urgent', 'high', 'medium', 'low', 'none']),
  labels: z.array(z.string().max(32)).max(12),
  estimate: z.number().int().min(1).max(100).nullable(),
  due: day.nullable(),
  assignee: AssigneeSchema.nullable(),
  parent: taskId.nullable(),
  blockedBy: ids,
  related: ids,
  github: z.object({ repo: z.string().max(200), host: z.string().max(200).optional(), number: z.number().int().positive(), url: z.string().max(500), step: z.enum(['investigate', 'fix']).optional(), investigated: z.boolean().optional() }).nullable(),
  deleted: z.boolean(),
  // The task in Linear, Jira or YouTrack, or which Mac is sending it there now (additive: an older Mac ignores it).
  tracker: z
    .union([
      z.object({ provider: z.enum(SYNC_PROVIDERS), team: z.string().max(200).optional(), id: z.string().min(1).max(200), key: z.string().max(100), url: z.string().max(500) }).strict(),
      z.object({ provider: z.enum(SYNC_PROVIDERS), team: z.string().max(200).optional(), claim: peerId, at: z.number().int().min(0) }).strict(),
    ])
    .nullable(),
};
/** A field's value checker: the fixed ones, a brief section, or someone working on it (their Claude running there: additive, BLG-278). */
export function fieldValue(name: string): z.ZodType | undefined {
  if (FIELD_VALUES[name]) return FIELD_VALUES[name];
  if (/^brief\.(goal|context|acceptance|decisions|questions|handoff)$/.test(name)) return z.string().max(20_000);
  if (/^(working|running)\.[\w-]{32}$/.test(name)) return z.literal(true).nullable();
  return undefined;
}

const PlanTaskSchema = z
  .object({ id: z.string().max(60), title: words(200), goal: words(4000).optional(), context: words(8000).optional(), acceptance: z.array(words(400)).max(20), blockedBy: z.array(z.string().max(60)).max(40), parent: z.string().max(60).optional(), touches: z.array(words(200)).max(20).optional(), assignee: z.enum(['claude', 'me']).optional(), estimate: z.number().optional(), priority: z.string().max(20).optional(), labels: z.array(words(32)).max(12).optional(), issueId: z.string().max(40).optional() })
  .passthrough();
export const PlanBodySchema = z.object({
  title: words(200),
  goal: words(8000),
  milestones: z.array(z.object({ id: z.string().max(60), title: words(200), goal: words(4000).optional(), criteria: z.array(words(400)).max(40), tasks: z.array(PlanTaskSchema), dependsOn: z.array(z.string().max(60)).optional() }).passthrough()),
});
export const ReviewSchema = z.object({
  id: z.string().regex(/^[\w-]{8,40}$/),
  by: peerId,
  name: words(80),
  kind: z.enum(['comment', 'approve', 'suggest']),
  text: words(8000).optional(),
  ops: z.array(z.unknown()).max(40).optional(),
  rev: z.number().int().min(0),
  at: z.number().int().min(0),
  settled: z.enum(['applied', 'dismissed']).optional(),
});
export const SharedPlanSchema = z.object({ id: z.string().regex(/^[\w-]{1,60}$/), title: words(200), body: PlanBodySchema, rev: z.number().int().min(0), status: z.enum(['draft', 'active', 'done']), reviews: z.array(ReviewSchema).max(200) });

const envPath = z.string().min(1).max(400);
const envKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(128);
const envWants = z.array(z.object({ path: envPath, keys: z.array(envKey).max(MAX_TEAM_ENV_KEYS) })).max(MAX_TEAM_ENV_FILES);
const envAskId = z.string().regex(/^[\w-]{8,40}$/);
const envPrint = z.string().regex(/^[\w-]{1,44}$/);
const envVersion = { l: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), a: z.union([peerId, z.literal('')]), at: z.number().int().min(0) };
export const EnvStateFiles = z.array(z.object({ path: envPath, keys: z.array(z.object({ k: envKey, h: envPrint, ...envVersion, c: z.literal(true).optional() })).max(MAX_TEAM_ENV_KEYS) })).max(MAX_TEAM_ENV_FILES);

const pluginId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

export const TeamMsg = z.discriminatedUnion('k', [
  z.object({ k: z.literal('repos'), prints: z.array(hex32).max(500) }),
  // `team`: who's on it already, by name (BLG-510: you're asked onto a group, not a pair).
  z.object({ k: z.literal('invite'), print: hex32, link: linkId, project: name, team: z.array(words(80)).max(50).optional() }),
  z.object({ k: z.literal('accept'), print: hex32, link: linkId, project: name }),
  z.object({ k: z.literal('decline'), print: hex32 }),
  // `all`: they left the whole team, not only the two of you (BLG-510).
  z.object({ k: z.literal('leave'), link: linkId, all: z.literal(true).optional() }),
  // A teammate took you off the whole team (BLG-1292): `by` is who did it. Older Macs drop it unread.
  z.object({ k: z.literal('removed'), link: linkId, by: words(80) }),
  // A friend request to someone on the team who isn't your friend (BLG-510), passed on by teammates
  // until it reaches them: a one-time invitation only they can use (`invite`), so it pairs with them alone.
  z.object({ k: z.literal('befriend'), link: linkId, id: z.string().regex(/^[\w-]{8,40}$/), from: peerId, to: peerId, name: words(80), invite: z.string().min(1).max(4000), expiresAt: z.number().int().min(0) }),
  // Who's on the team, as this Mac knows it (BLG-510): each line last-writer-wins on `at`.
  z.object({ k: z.literal('roster'), link: linkId, members: z.array(z.object({ peerId, name: words(80), since: z.number().int().min(0), on: z.boolean(), at: z.number().int().min(0), by: words(80).optional() })).max(200) }),
  z.object({ k: z.literal('ops'), link: linkId, tasks: z.array(TaskDelta).max(50) }),
  // `sums`: this Mac catches up by task versions (`sums` below) rather than a whole copy (BLG-1305). Older Macs leave it out, and drop it unread.
  z.object({ k: z.literal('digest'), link: linkId, hash: z.string().regex(/^[0-9a-f]{64}$/), sums: z.literal(true).optional() }),
  // Each task's version as this Mac has it (BLG-1305), in parts (`part` of `of`, one `round`): the other Mac sends back only the tasks that differ.
  z.object({ k: z.literal('sums'), link: linkId, round: z.string().regex(/^[\w-]{6,24}$/), part: z.number().int().min(0).max(MAX_SUM_PARTS - 1), of: z.number().int().min(1).max(MAX_SUM_PARTS), tasks: z.array(z.tuple([taskId, z.string().regex(/^[\w-]{6,24}$/)])).max(SUMS_PER_PART) }),
  z.object({ k: z.literal('plan'), link: linkId, plan: SharedPlanSchema }),
  z.object({ k: z.literal('plan_gone'), link: linkId, id: z.string().max(60) }),
  z.object({ k: z.literal('context'), link: linkId, text: words(MAX_PROJECT_CONTEXT), by: words(80), at: z.number().int().min(0) }),
  z.object({ k: z.literal('review'), link: linkId, plan: z.string().max(60), review: ReviewSchema.omit({ by: true, name: true, settled: true }) }),
  z.object({ k: z.literal('knock'), link: linkId, id: knockId, task: taskId, note: words(500).optional() }),
  z.object({ k: z.literal('knock_answer'), link: linkId, id: knockId, answer: z.enum(['view', 'contribute', 'decline', 'gone']), ws: z.string().regex(/^[\w:.-]{1,80}$/).optional() }),
  z.object({ k: z.literal('knock_cancel'), link: linkId, id: knockId }),
  z.object({ k: z.literal('env_state'), link: linkId, files: EnvStateFiles }),
  z.object({ k: z.literal('env_share'), link: linkId, id: envAskId, keys: z.array(z.object({ path: envPath, k: envKey, h: envPrint, ...envVersion })).max(MAX_TEAM_ENV_KEYS) }),
  z.object({ k: z.literal('env_ask'), link: linkId, id: envAskId, wants: envWants }),
  z.object({ k: z.literal('env_give'), link: linkId, id: envAskId, files: z.array(z.object({ path: envPath, vars: z.record(envKey, z.string().max(32_000)), v: z.record(envKey, z.object(envVersion)).optional() })).max(MAX_TEAM_ENV_FILES) }),
  z.object({ k: z.literal('env_no'), link: linkId, id: envAskId }),
  // Work on a project with no shared repository as a team: its key, made for this (project-invites.ts).
  z.object({ k: z.literal('project_invite'), key: z.string().regex(/^invited:[0-9a-f]{32}$/), label: name, id: envAskId }),
  z.object({ k: z.literal('plug_have'), link: linkId, of: peerId, dev: z.string().regex(/^[\w-]{1,24}$/), name: words(80), at: z.number().int().min(0), plugins: z.array(z.object({ id: pluginId, name: words(40), version: words(40) })).max(40) }),
  z.object({ k: z.literal('plug_digest'), link: linkId, plugin: pluginId, hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ k: z.literal('plug_sums'), link: linkId, plugin: pluginId, keys: z.record(z.string().min(1).max(MAX_STORED_KEY), z.string().max(80)), back: z.literal(true).optional() }),
  z.object({ k: z.literal('plug_ops'), link: linkId, plugin: pluginId, recs: z.array(RecSchema).max(500) }),
  z.object({ k: z.literal('plug_live'), link: linkId, plugin: pluginId, id: envAskId, from: peerId, name: words(80), what: z.enum(['say', 'here']), topic: words(80).optional(), data: z.json().optional() }),
  z.object({ k: z.literal('plug_tell'), link: linkId, plugin: pluginId, id: envAskId, from: peerId, name: words(80), to: peerId, title: words(140), body: words(400), screen: words(40).optional(), ref: words(400).optional() }),
  z.object({ k: z.literal('plug_ask'), link: linkId, plugin: pluginId, name: words(40) }),
]);
export type TeamMsg = z.infer<typeof TeamMsg>;
export type PluginMsg = Extract<TeamMsg, { k: `plug_${string}` }>;

/**
 * A message for a Beluga from before YouTrack: it drops a whole frame whose author it doesn't know,
 * and would never get those tasks. YouTrack's lines go to it as Beluga's own.
 */
export function forOlder(m: TeamMsg): TeamMsg {
  if (m.k !== 'ops') return m;
  type By = z.infer<typeof ActorSchema>;
  const known = (by: By): By => (by.kind === 'person' && by.id === 'sync:youtrack' ? { kind: 'beluga' } : by);
  return { ...m, tasks: m.tasks.map((t) => ({ ...t, acts: t.acts.map((a) => ({ ...a, by: known(a.by) })), ...(t.born ? { born: { ...t.born, by: known(t.born.by) } } : {}) })) };
}

const frameId = z.string().regex(/^[\w-]{8,40}$/);
export const TeamFrame = z.union([z.object({ f: frameId, m: TeamMsg }), z.object({ ack: frameId })]);
export type TeamFrame = z.infer<typeof TeamFrame>;

export function parseTeamFrame(raw: unknown): TeamFrame | undefined {
  const parsed = TeamFrame.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}
