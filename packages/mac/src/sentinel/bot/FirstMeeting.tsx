import { Icon } from '../../components/Icon.js';
import { FIRST_SENTINEL_CHAT, sentinelChatChannel } from '@beluga/core/sentinel/model.js';
import { useActions } from '../../lib/actions.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { NewOne } from './NewOne.js';
import s from './new.module.css';

const SUGGEST = 'I’m new to this. Look at my projects and what they use, and suggest three helpers I could have, each in one plain line. Set them up when I say yes.';

/** Nobody here yet: the page to make one, with what they are, and your agent to suggest a few. */
export function FirstMeeting() {
  const api = useApi();
  const actions = useActions();
  const active = useApp((st) => st.sentinel.chats?.active ?? FIRST_SENTINEL_CHAT);
  const talked = useApp((st) => st.log.some((l) => l.channel === sentinelChatChannel(active)));
  const talk = (words?: string): void => {
    if (words) void api.session.submit(words, { channel: sentinelChatChannel(active) });
    actions.run({ type: 'view', view: { kind: 'sentinel_chat', chat: active } });
  };
  return (
    <NewOne first>
      <button type="button" className={s.link} data-lead onClick={() => talk(SUGGEST)}>
        <Icon name="sparkles" size={12} />
        Suggest some for me
      </button>
      {talked ? (
        <button type="button" className={s.link} onClick={() => talk()}>
          Back to your conversation
        </button>
      ) : null}
    </NewOne>
  );
}
