import path from 'node:path';
import { ownWorkOf } from '../../../machines/own-work.js';
import { belugaHome } from '../../home.js';
import { botChannel, botOf } from '../../sentinel/bot.js';
import { readsPrivate } from '../../sentinel/clone.js';
import { sentinelOf } from '../../sentinel/registry.js';
import type { Session } from '../../session.js';
import type { Store } from '../../store.js';
import type { DemoSlack } from '../demo-slack.js';
import type { SlackDeps } from '../service.js';
import { SlackWeb } from '../web.js';
import { SlackApps } from './apps.js';
import { whalesFile } from './kept.js';
import { ReportBox } from './report-box.js';
import { whalePng } from './picture.js';
import { attachReports, attachWhales } from './registry.js';
import { talkHolds } from '../../../factory/talk-home.js';
import { coverHomeOf } from '../../../factory/cover-home.js';
import { loadOutside, outsideFile } from '../../outside/files.js';
import { outsideOf } from '../../outside/launch.js';
import { type SlackHere, WhaleSlack } from './service.js';

/** The whales' part of Slack for the daemon: the pod it speaks for, your other computers, and what it tells you. */
export interface WhalesHost {
  readonly session: Session;
  readonly store: Store;
  readonly demo: DemoSlack | undefined;
  readonly slack: () => SlackHere | undefined;
  readonly sendOwn: (channel: string, payload: unknown, to?: string) => void;
}

/** A name typed in steps is one change in Slack. */
const SETTLED_MS = 3_000;
/** How often reports that didn't get out are tried again. */
const REPORTS_MS = 30_000;

export function launchSlackWhales({ session, store, demo, slack, sendOwn }: WhalesHost): { readonly service: WhaleSlack; readonly box: ReportBox; readonly port: NonNullable<SlackDeps['whales']>; readonly start: () => void; readonly stop: () => void } {
  const pod = () => sentinelOf(session);
  const atStart = demo ? undefined : loadOutside(outsideFile(belugaHome())).talk?.factory;
  const talksFrom = (): string | undefined => outsideOf(session)?.kept().talk?.factory ?? atStart;
  const service = new WhaleSlack({
    file: demo ? null : whalesFile(belugaHome()),
    slack,
    whales: {
      get: (id) => pod()?.get(id),
      reach: (id, on) => {
        const s = pod()?.get(id);
        if (!s) return;
        const others = (s.outside?.apps ?? []).filter((x) => x !== 'slack');
        // Who may ask is yours to say. Until you did, others may, unless it reads what is private.
        pod()!.setOutside(id, { apps: on ? [...others, 'slack'] : others, others: s.outside?.others ?? !readsPrivate(s) });
      },
      hear: async (ask) => pod()?.heardOutside(ask),
      took: (key) => pod()?.tookOutside({ app: 'slack', key }) ?? false,
    },
    web: (token) => new SlackWeb(token, demo?.web),
    apps: (token) => new SlackApps(token, demo?.web),
    picture: (s) => whalePng(botOf(s)),
    dispatch: (a) => store.dispatch(a),
    sendOwn,
    hearsHere: (id) => ownWorkOf(session)?.hearsHere(id) ?? true,
    talks: () => ownWorkOf(session)?.announce(),
    holds: () => talkHolds(session, talksFrom()),
    tell: (id, text) => store.dispatch({ type: 'system', level: 'warn', channel: botChannel(id), text }),
    notify: (id, title, body) => session.notifier.notify({ kind: 'background', tag: 'sentinel', title, body, channel: botChannel(id) }),
    ...(demo ? { connect: demo.connect } : {}),
  });
  const box = new ReportBox({
    file: demo ? null : path.join(belugaHome(), 'slack-reports.json'),
    now: Date.now,
    post: (id, text, run) => service.report(id, text, run),
    there: (id, run, since) => service.reported(id, run, since),
    refused: (id, err) => service.reportRefused(id, err),
    // Also while what a factory did is still on its way here: the newest few are picked from all of it.
    holds: () => talkHolds(session, talksFrom()) || coverHomeOf(session)?.isTaking === true,
    mine: (id) => ownWorkOf(session)?.scheduledHere(id) ?? true,
    log: (line) => console.warn(`[slack] ${line}`),
  });
  const offs: Array<() => void> = [];
  let soon: NodeJS.Timeout | undefined;
  return {
    service,
    box,
    port: { changed: () => service.changed(), mine: (id) => pod()?.get(id) !== undefined, asked: (id, m) => service.asked(id, m), keyOf: () => service.keyOf() },
    start: () => {
      attachWhales(session, service);
      attachReports(session, box);
      const sentinels = pod();
      if (sentinels) {
        offs.push(
          sentinels.onChange((c) => {
            // One taken from another computer of yours was taken out of Slack there.
            if (c.removed) return c.remote ? undefined : c.ids.forEach((id) => service.gone(id));
            clearTimeout(soon);
            soon = setTimeout(() => service.look(), SETTLED_MS);
            soon.unref();
          }),
          sentinels.onRunEnd((s, run) => {
            if (run.state !== 'done' || !service.reportsTo(s.id)) return;
            const text = sentinels.tellable(run);
            if (!text) return;
            box.add({ run: run.id, whale: s.id, at: run.endedAt ?? run.startedAt, text });
            void box.look();
          }),
        );
        const looks = setInterval(() => void box.look(), REPORTS_MS);
        looks.unref();
        offs.push(() => clearInterval(looks));
      }
      service.start();
    },
    stop: () => {
      clearTimeout(soon);
      for (const off of offs.splice(0)) off();
      box.stop();
      attachReports(session, undefined);
      service.stop();
      attachWhales(session, undefined);
    },
  };
}
