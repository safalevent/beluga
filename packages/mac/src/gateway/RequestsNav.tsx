import { Icon } from '../components/Icon.js';
import { Badge } from '../components/ui.js';
import { t } from '../i18n/index.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { Row } from '../layout/sidebar-parts.js';
import { useNotChatRowShows } from '../layout/ChatFilter.js';
import { waitingForYou } from './RequestsView.js';

/** A request still going: sent, queued, being worked on, or waiting on an approval. */
const isLive = (t: { readonly state: string }): boolean => t.state === 'sent' || t.state === 'queued' || t.state === 'working' || t.state === 'awaiting_approval';

/**
 * Whether Requests has a row in the sidebar. Only while a request waits for you or is still going (or
 * you're looking at them): past ones are in the Inbox's ••• (layout/ChatsMenu.tsx). Never while the
 * chat filter is on, unless you're looking at them.
 */
export function useRequestsShown(): boolean {
  const here = useApp((st) => st.gateway.enabled && st.view.kind === 'requests');
  const any = useApp((st) => st.gateway.enabled && (waitingForYou(st.gateway.tasks) > 0 || st.gateway.tasks.some(isLive)));
  // The chat filter on: not a conversation, so it goes (layout/ChatFilter.tsx).
  return useNotChatRowShows(here) && (here || any);
}

/** How many requests there are at all (0 while the gateway is off): the Inbox's ••• opens them when the row is gone. */
export const useRequestsCount = (): number => useApp((st) => (st.gateway.enabled ? st.gateway.tasks.length : 0));

/** How many requests wait for you. */
export const useRequestsWaiting = (): number => useApp((st) => waitingForYou(st.gateway.tasks));

/** The sidebar's Requests row (tasks between Claudes), with how many wait for you. Only while the gateway runs. */
export function RequestsNav() {
  const actions = useActions();
  const shown = useRequestsShown();
  const selected = useApp((st) => st.view.kind === 'requests');
  const waiting = useRequestsWaiting();
  const live = useApp((st) => st.gateway.tasks.filter(isLive).length);
  if (!shown) return null;
  const words = waiting ? `${waiting} waiting for you` : live ? `${live} in progress` : 'Tasks between agents';
  return (
    <Row
      icon={<Icon name="hand" size={14} />}
      label="Requests"
      second={{ line: t(words) }}
      detail={words}
      selected={selected}
      onClick={() => actions.run({ type: 'view', view: { kind: 'requests' } })}
      trailing={waiting ? <Badge count={waiting} urgent /> : null}
    />
  );
}
