import { z } from 'zod';
import { RunMentionsOn } from '../shared/factory.js';

/**
 * The Slack bot (docs/slack.md; see api.ts): connect this Beluga to a team's Slack app, open a
 * Connect link from Slack, say where mentions go, disconnect. Tokens go in once and never come back
 * out. Browser-safe: zod only.
 */

const token = z.string().trim().min(1).max(400);
const whale = z.string().min(1).max(100);
const project = z.string().min(1).max(200);

export const SLACK_API = {
  // The app's manifest and Slack's new-app page with it filled in: → { manifest, url }.
  'slack.manifest': { args: z.tuple([]) },
  // Connect with the app's two tokens (the person who made it): → { ok: true, team } or { ok: false, error }.
  'slack.setup': { args: z.tuple([token, token]) },
  // A Connect link from Slack (beluga://slack/connect?…): → { ok: true, team } or { ok: false, error }.
  'slack.connectLink': { args: z.tuple([z.string().min(1).max(8_000)]) },
  // Keep (true) or turn down the team's app a Connect link brought (shown in Settings › Connections › Slack until you answer).
  'slack.answerLink': { args: z.tuple([z.boolean()]) },
  'slack.disconnect': { args: z.tuple([]) },
  // Where mentions go: channel id → project, and the project for the rest (null: none).
  'slack.setProjects': { args: z.tuple([z.record(z.string().regex(/^[A-Z0-9]{2,30}$/), project), project.nullish()]) },
  // Pause Slack on all your computers until a time (ms; Number.MAX_SAFE_INTEGER: until turned back on), or null to turn it back on.
  'slack.pause': { args: z.tuple([z.number().int().nonnegative().nullish()]) },
  // The channels Beluga is in: → [{ id, name, private }].
  'slack.channels': { args: z.tuple([]) },
  // A chat started from Slack (`ws:<id>`): its replies to the thread on (true) or off. Its reactions go on either way.
  'slack.setReplies': { args: z.tuple([z.string().regex(/^ws:[\w-]{1,200}$/), z.boolean()]) },
  // Chats started from Slack that are about to end (merged, archived, deleted): a summary goes to their thread first (true) or not. Said before the action.
  'slack.endSummary': { args: z.tuple([z.array(z.string().regex(/^ws:[\w-]{1,200}$/)).min(1).max(1000), z.boolean()]) },
  // The key that makes Slack users for whales (the team app's User OAuth Token): → { ok: true, by } or { ok: false, error }.
  'slack.setupWhales': { args: z.tuple([token]) },
  'slack.forgetWhalesKey': { args: z.tuple([]) },
  // Give a whale a Slack user of its own, or go on where that stopped: → { ok: true } or { ok: false, error }.
  'slack.addWhale': { args: z.tuple([whale]) },
  // Take it out of Slack: its app is deleted there, its tokens forgotten here.
  'slack.removeWhale': { args: z.tuple([whale]) },
  // The channels its reports can go to: → [{ id, name, private }].
  'slack.whaleChannels': { args: z.tuple([whale]) },
  // Where its reports go (null: nowhere).
  'slack.setWhaleReports': { args: z.tuple([whale, z.object({ id: z.string().regex(/^[A-Z0-9]{2,30}$/), name: z.string().min(1).max(120) }).nullable()]) },
  // Where a mention of you runs (BLG-1521): your own computers, a factory, or ask each time.
  'slack.setRunMentionsOn': { args: z.tuple([RunMentionsOn]) },
} as const;
