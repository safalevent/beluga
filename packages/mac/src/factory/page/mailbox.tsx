import { useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { MailboxAdmin } from './mailbox-admin.js';
import { isolationLine, boxWords } from './mailbox-words.js';
import { useFactoryCall } from './use-factory-call.js';
import { FactorySaidLine } from './said.js';
import p from './page.module.css';

/**
 * Your mailbox at the factory for outside friends (BLG-1577), behind the factory page's •••: your own
 * switch, Keep My Messages on <factory> While I'm Offline (off by default), your box's use (only
 * yours), and a line when the drop is kept apart less strongly. Turning it off: your Beluga takes
 * what's in the box first, then the factory deletes it.
 */
export function MailboxSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const drop = factory.drop;
  // What was just asked shows at once, until the factory answers (BLG-1672).
  const [want, setWant] = useState<boolean>();
  const busy = want !== undefined;
  const set = (on: boolean): void => {
    setWant(on);
    void call('factory.drop.mine', [factory.id, on], on ? `Your messages wait on ${factory.name} while you’re offline.` : 'Took what was there, and deleted your box.').finally(() => setWant(undefined));
  };
  const weaker = isolationLine(drop);
  return (
    <Sheet title="Mailbox for Outside Friends" subtitle={`Friends who aren’t members of ${factory.name} can leave you messages there while you’re offline.`} icon="inbox" close={close}>
      <div className={p.stack}>
        <FactorySaidLine factory={factory.id} />
        {/* An admin turns it on here too (BLG-1672): before, this sheet only said the admins hadn't. */}
        {factory.you.role === 'admin' ? <MailboxAdmin factory={factory} /> : null}
        {!drop?.on ? (
          factory.you.role === 'admin' ? null : <div className={p.dim}>{factory.name}’s admins haven’t turned this on.</div>
        ) : (
          <>
            <label className={p.preset}>
              <input type="checkbox" checked={want ?? drop.mine} disabled={busy} onChange={(e) => set(e.target.checked)} aria-label={`Keep My Messages on ${factory.name} While I’m Offline`} />
              <span className={p.rowText}>
                <span>Keep My Messages on {factory.name} While I’m Offline</span>
                <span className={p.dim}>They are sealed for you: {factory.name} and its admins can’t read them. Off takes what’s there first, then deletes your box.</span>
              </span>
            </label>
            {drop.mine ? <div className={p.dim} data-drop-use="mine">Your box: {boxWords(drop.use)}</div> : null}
          </>
        )}
        {weaker && factory.you.role !== 'admin' ? <div className={p.dim} data-drop-isolation="process">{weaker}</div> : null}
      </div>
    </Sheet>
  );
}
