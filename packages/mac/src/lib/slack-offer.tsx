import type { AppState } from '@beluga/core/store.js';
import { type SlackEndKind, slackEndsOf, slackPlace } from '@beluga/core/slack/offers.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { Alert } from '../components/Alert.js';
import { SlackMark } from '../components/SlackMark.js';
import { useBeluga } from './beluga.js';
import { type NativeSheet, openSheet } from './sheets.js';

/**
 * A chat started from Slack is about to end by a button (docs/slack.md): after that action's own
 * dialog, a second one asks whether its thread gets a summary. Beluga writes and posts it before the
 * chat goes. Ordered from a chat, the same question is a card there instead (core/slack/launch.ts).
 */

type SlackSheet = Extract<NativeSheet, { kind: 'slack_summary' }>;

/** Go on with the action. Call `answer` right before it, on the same connection, so Beluga has the choice first. */
export type EndRun = (answer: () => void) => void;

function offerOf(st: AppState, ids: readonly string[], what: SlackEndKind): { readonly chats: readonly string[]; readonly to: string } {
  const open = st.slack.ends ?? [];
  if (!open.length) return { chats: [], to: '' };
  const all = st.projects.flatMap((p) => p.workspaces);
  const chats = slackEndsOf(all, ids, what, (c) => open.includes(c));
  return { chats, to: chats.length === 1 ? slackPlace(all, chats[0]!) : `their ${chats.length} Slack threads` };
}

/**
 * Ask about a summary when what ends came from Slack, else go on at once. `close` takes the dialog
 * that was confirmed off the screen first; Cancel in the question leaves everything as it is.
 */
export function askSlack(client: SocketClient, ids: readonly string[], what: SlackEndKind, close: () => void, run: EndRun): void {
  const { chats, to } = offerOf(client.store.getState(), ids, what);
  if (!chats.length) return run(() => undefined);
  close();
  openSheet({
    kind: 'slack_summary',
    what,
    to,
    count: chats.length,
    // Nobody hears of it here when the answer fails: Beluga then asks in the chat itself.
    run: (send) => run(() => void client.api.slack.endSummary([...chats], send).catch(() => undefined)),
  });
}

export function useAskSlack(ids: readonly string[], what: SlackEndKind): (close: () => void, run: EndRun) => void {
  const { client } = useBeluga();
  return (close, run) => askSlack(client, ids, what, close, run);
}

/** A merge button with no dialog of its own. */
export function askSlackFirst(client: SocketClient, wsIds: string | readonly string[], run: () => void): void {
  askSlack(client, typeof wsIds === 'string' ? [wsIds] : wsIds, 'merge', () => undefined, (answer) => (answer(), run()));
}

function wordsOf(what: SlackEndKind, one: boolean): string {
  const [from, chats] = one ? ['This chat was started from Slack.', 'the chat'] : ['These chats were started from Slack.', 'the chats'];
  if (what === 'merge') return `${from} After the merge, Beluga posts a short summary in the thread. Don’t Send merges without one.`;
  return `${from} Beluga posts a short summary in the thread, then ${what}s ${chats}. Don’t Send ${what}s ${chats} without one.`;
}

export function SlackSummaryAlert({ sheet, close }: { sheet: SlackSheet; close: () => void }) {
  const choose = (send: boolean) => (): void => {
    close();
    sheet.run(send);
  };
  return (
    <Alert
      mark={<SlackMark size={24} />}
      title={`Send a summary to ${sheet.to}?`}
      message={wordsOf(sheet.what, sheet.count === 1)}
      confirm={{ label: 'Send', onClick: choose(true) }}
      alternative={{ label: 'Don’t Send', onClick: choose(false) }}
      onCancel={close}
    />
  );
}
