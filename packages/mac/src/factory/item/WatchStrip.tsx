import { useState } from 'react';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { thisComputer } from '../../lib/os-words.js';
import { nameIn, useFactoryCall } from '../page/use-factory-call.js';
import { useFactoryItem } from './use-factory-item.js';
import c from '../../machines/machines.module.css';

/**
 * Someone else's item on a factory that people can see and not edit (BLG-1529): watch-only, as work another device asked for
 * is (machines/AskedBy.tsx). One line in the box's place, <name>'s chat: you can see it, and Knock: its
 * owner gets Allow or Not Now.
 */

/** Whether this page's box is watch-only: another member's item you may not work on. */
export function useFactoryWatchOnly(): boolean {
  const here = useFactoryItem();
  return Boolean(here && !here.mayWork);
}

export function FactoryWatchStrip() {
  const here = useFactoryItem();
  const call = useFactoryCall();
  const [knocked, setKnocked] = useState(false);
  if (!here) return null;
  const { factory, item } = here;
  const owner = nameIn(factory, item.owned.owner);
  const knock = (): void => {
    setKnocked(true);
    void call('factory.knock', [factory.id, item.item], `Asked ${owner} to let you in.`).then((ok) => (ok === undefined ? setKnocked(false) : undefined));
  };
  return (
    <div className={c.askedStrip} role="status" aria-label={`${owner}’s: you can see it`}>
      <Icon name="eye" size={16} />
      <span className={c.askedWords}>
        <span className={c.askedTitle}>You can see {owner}’s chat, not edit it</span>
        <span className={c.askedSub}>{knocked ? `You knocked. ${owner} gets Allow or Not Now.` : `Knock to ask to write in it, or copy it to ${thisComputer()} from ••• above.`}</span>
      </span>
      <Button variant="primary" icon="hand" onClick={knock} disabled={knocked}>
        {knocked ? 'Knocked' : 'Knock'}
      </Button>
    </div>
  );
}
