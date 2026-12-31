import type { Session } from '../core/session.js';
import { endingsOf, needSlack } from '../core/slack/launch.js';
import { needWhales, whalesInSlack } from '../core/slack/whales/registry.js';
import { createAppUrl, slackManifest } from '../core/slack/manifest.js';
import type { Args, Method } from './api.js';

/** What each `slack.*` method does (see slack-api.ts). Results never carry a token. */

type SlackMethod = Extract<Method, `slack.${string}`>;
type SlackHandlers = { readonly [M in SlackMethod]: (s: Session, ...args: Args<M>) => unknown };

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

/** A failure is an answer the page shows next to the field, not a failed call. */
async function answer<T extends object>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await run()) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export const SLACK_HANDLERS = {
  'slack.manifest': () => {
    const manifest = slackManifest();
    return { manifest: JSON.stringify(manifest, null, 2), url: createAppUrl(manifest) };
  },
  'slack.setup': (s, bot, app) => answer(() => needSlack(s).setup(bot, app)),
  'slack.connectLink': (s, url) => answer(() => needSlack(s).connectLink(url)),
  'slack.answerLink': (s, yes) => answer(async () => (await needSlack(s).answerLink(yes), {})),
  // Its whales go first: only this workspace's key can take them out.
  'slack.disconnect': async (s) => {
    await whalesInSlack(s)?.leaveAll();
    await needSlack(s).disconnect();
  },
  'slack.setupWhales': (s, key) => answer(() => needWhales(s).setup(key)),
  'slack.forgetWhalesKey': (s) => needWhales(s).forgetKey(),
  'slack.addWhale': (s, id) => answer(async () => (await needWhales(s).add(id), {})),
  'slack.removeWhale': (s, id) => needWhales(s).remove(id),
  'slack.whaleChannels': (s, id) => needWhales(s).channels(id),
  'slack.setWhaleReports': (s, id, channel) => needWhales(s).setReports(id, channel ?? null),
  'slack.setProjects': (s, channels, defaultProject) => needSlack(s).setProjects(channels, defaultProject ?? null),
  'slack.pause': (s, until) => needSlack(s).pause(until ?? null),
  'slack.setReplies': (s, chat, on) => needSlack(s).setReplies(chat, on),
  'slack.endSummary': (s, chats, send) => endingsOf(s)?.answer(chats, send),
  'slack.channels': (s) => needSlack(s).channels(),
  // Where mentions run (BLG-1540): your computers, a factory you're in, or ask each time.
  'slack.setRunMentionsOn': (s, runOn) => needSlack(s).setRunOn(runOn),
} satisfies SlackHandlers;
