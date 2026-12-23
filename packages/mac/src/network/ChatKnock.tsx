import type { ReactNode } from 'react';
import { chatKnockSees, chatKnockWords } from '@beluga/core/friend-share-store.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Avatar, Button, IconButton, cx } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { sayFailed } from '../lib/step-attempt.js';
import s from '../team/team.module.css';

/**
 * A friend who opened a link to this chat asks to be let in: the card in the chat, until it is
 * answered. A viewer is the main choice; one who has a part of the project already comes in with
 * the role they have there.
 */
export function ChatKnockCard({ id, children }: { id: string; children: ReactNode }) {
  const k = useApp((st) => (id ? st.chatKnocks.find((x) => x.id === id) : undefined), sameDeep);
  const api = useApi();
  if (!k) return <>{children}</>;
  const answer = (how: 'view' | 'contribute' | 'decline') => () => void api.chats.answerKnock(k.id, how).catch((err: unknown) => sayFailed('That didn’t go through', err));
  return (
    <section className={cx(s.offer, s.offerInChat)} aria-label={chatKnockWords(k)}>
      <Avatar name={k.name} id={k.peerId} size={26} />
      <div className={s.offerText}>
        <span className={s.offerTitle}>{chatKnockWords(k)}</span>
        <span className={s.offerDetail}>{chatKnockSees(k)}</span>
      </div>
      <Button size="small" variant="quiet" onClick={answer('decline')}>
        Not Now
      </Button>
      <Button size="small" variant="primary" onClick={answer(k.role ?? 'view')}>
        {k.role ? 'Let In' : 'Let In as Viewer'}
      </Button>
      {k.role ? null : (
        <ActionsDropdown items={[{ label: 'Let In as Editor', hint: 'They can also talk to your agent here', onSelect: answer('contribute') }]}>
          <IconButton size="small" icon="more" label={`More for ${k.name}’s knock`} />
        </ActionsDropdown>
      )}
    </section>
  );
}
