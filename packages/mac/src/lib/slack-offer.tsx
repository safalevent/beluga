import { type ReactElement, useState } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { type SlackEndKind, slackEndsOf, slackPlace } from '@beluga/core/slack/offers.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { Icon, type IconName } from '../components/Icon.js';
import { SlackMark } from '../components/SlackMark.js';
import { cx } from '../components/ui.js';
import { Switch } from '../dialogs/settings-controls.js';
import { useApi, useApp } from './beluga.js';
import { openSheet } from './sheets.js';
import { sameDeep } from './stable.js';
import s from './slack-offer.module.css';

/**
 * A chat started from Slack is about to end (docs/slack.md): the dialog that merges, archives or
 * deletes it offers a summary for its thread. Beluga writes and posts it before the chat goes.
 */

export interface SlackOffer {
  /** The card with its switch, or null when no Slack thread waits for an answer. */
  readonly box: ReactElement | null;
  /** Keep the choice: called right before the action, on the same connection, so Beluga has it first. */
  readonly answer: () => void;
}

function offerOf(st: AppState, ids: readonly string[], what: SlackEndKind): { readonly chats: readonly string[]; readonly to: string } {
  const open = st.slack.ends ?? [];
  if (!open.length) return { chats: [], to: '' };
  const all = st.projects.flatMap((p) => p.workspaces);
  const chats = slackEndsOf(all, ids, what, (c) => open.includes(c));
  return { chats, to: chats.length === 1 ? slackPlace(all, chats[0]!) : `their ${chats.length} Slack threads` };
}

interface Step {
  readonly icon: IconName | 'slack-mark';
  readonly label: string;
}

/** What happens with the switch on, in order: a chat that goes is taken away last, a merge comes first. */
function stepsOf(what: SlackEndKind, one: boolean, place: string): readonly Step[] {
  const write: Step = { icon: 'sparkles', label: `Read the ${one ? 'chat' : 'chats'} and write a summary` };
  const post: Step = { icon: 'slack-mark', label: `Post in ${place}` };
  if (what === 'merge') return [{ icon: 'merge', label: 'Merge' }, write, post];
  return [write, post, what === 'delete' ? { icon: 'trash', label: 'Delete' } : { icon: 'archive', label: 'Archive' }];
}

function OfferCard({ what, one, to, on, onChange }: { what: SlackEndKind; one: boolean; to: string; on: boolean; onChange: (on: boolean) => void }) {
  // Slack's mark says Slack: "#payments", "its thread", "their 3 threads".
  const place = to.replace('Slack ', '');
  const title = `Send a summary to ${place}`;
  return (
    <section className={s.card} aria-label={`Slack: ${title}`} data-slack-offer={on ? 'on' : 'off'}>
      <div className={s.head} onClick={() => onChange(!on)}>
        <span className={s.mark}>
          <SlackMark size={22} />
        </span>
        <div className={s.text}>
          <span className={s.title}>{title}</span>
          <span className={s.detail}>{one ? 'This chat was started from Slack' : 'These chats were started from Slack'}</span>
        </div>
        {/* The row switches too: the switch's own click stops here, so one press counts once. */}
        <span className={s.mark} onClick={(e) => e.stopPropagation()}>
          <Switch on={on} onChange={onChange} label={`${title} in Slack`} />
        </span>
      </div>
      <ol className={cx(s.steps, !on && s.off)}>
        {stepsOf(what, one, place).map((x) => (
          <li key={x.label} className={s.step}>
            {x.icon === 'slack-mark' ? <SlackMark size={12} /> : <Icon name={x.icon} size={13} />}
            {x.label}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function useSlackOffer(ids: readonly string[], what: SlackEndKind): SlackOffer {
  const api = useApi();
  const { chats, to } = useApp((st) => offerOf(st, ids, what), sameDeep);
  const [send, setSend] = useState(false);
  if (!chats.length) return { box: null, answer: () => undefined };
  return {
    box: <OfferCard what={what} one={chats.length === 1} to={to} on={send} onChange={setSend} />,
    // Nobody hears of it here when this fails: Beluga then asks in the chat itself.
    answer: () => void api.slack.endSummary([...chats], send).catch(() => undefined),
  };
}

/** A merge button with no dialog of its own: ask first when the work came from Slack, else go on at once. */
export function askSlackFirst(client: SocketClient, wsIds: string | readonly string[], label: string, run: () => void): void {
  const ids = typeof wsIds === 'string' ? [wsIds] : wsIds;
  if (!offerOf(client.store.getState(), ids, 'merge').chats.length) return run();
  openSheet({ kind: 'confirm', icon: 'merge', title: `${label}?`, message: 'This work was asked for in Slack.', confirm: label, slack: { ids, what: 'merge' }, run });
}
