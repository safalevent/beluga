import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon.js';
import { Avatar, Button, cx } from '../../components/ui.js';
import { Sheet } from './parts.js';
import type { ShareCandidate } from './SharePicker.js';
import s from './sharing.module.css';

/** Their Beluga's answer to whether it could take this worktree: yes, or why not (BLG-614). */
type Check = { readonly ok: boolean; readonly why?: string };

/** Sending a worktree to someone (what Hand off was, BLG-967): who may, and whether their Mac has the repository. */
export interface TakeOver {
  readonly candidates: readonly ShareCandidate[];
  readonly check: (peerId: string) => Promise<{ ok: boolean; why?: string }>;
  readonly onTakeOver: (peerId: string) => void;
}

/**
 * Asks everyone's Mac at once, as the page opens, whether it could take the worktree (BLG-614), so
 * the answers are mostly in by the time you pick. An older Beluga, or one offline, doesn't answer
 * for 8 seconds and then may (the daemon lets it go ahead). Nobody asked yet counts as asking.
 */
function useChecks(takeOver: TakeOver): Readonly<Record<string, Check>> {
  const [checks, setChecks] = useState<Readonly<Record<string, Check>>>({});
  const ask = takeOver.candidates.filter((c) => !c.why).map((c) => c.peerId);
  const key = ask.join(',');
  useEffect(() => {
    let live = true;
    for (const peerId of ask) {
      void takeOver
        .check(peerId)
        .then((r) => r, () => ({ ok: true }))
        .then((r) => live && setChecks((c) => ({ ...c, [peerId]: r })));
    }
    return () => {
      live = false;
    };
    // Asked once per person while the page is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return checks;
}

/** Why someone can't get the copy: their Beluga's too old, or their Mac said no. */
function whyNot(c: ShareCandidate, check: Check | undefined): string | undefined {
  if (c.why) return c.why;
  return check && !check.ok ? (check.why ?? `${c.name} can’t take it`) : undefined;
}

/**
 * Send a copy (BLG-967, BLG-1086): the Share sheet's other page, one choice and one button. Pick
 * who, Send: they get the branch, the chat and a handoff note, and their agent carries on. "Can
 * fork" is the other way round: they copy it themselves, when they like. Someone who can't take it
 * says why on their row and can't be picked; the button says when it's still asking.
 */
export function SendCopySheet({ name, takeOver, back, close }: { readonly name: string; readonly takeOver: TakeOver; readonly back: () => void; readonly close: () => void }) {
  const [who, setWho] = useState('');
  const checks = useChecks(takeOver);
  const picked = takeOver.candidates.find((c) => c.peerId === who && !whyNot(c, checks[c.peerId]));
  const asking = Boolean(picked && !checks[picked.peerId]);
  const blocked = !picked || asking;
  const send = (): void => {
    if (!picked || blocked) return;
    takeOver.onTakeOver(picked.peerId);
  };
  return (
    <Sheet
      title={`Send a copy of “${name}”`}
      subtitle="Their agent carries on with it on their computer. You can follow along."
      icon="send"
      close={close}
      onReturn={send}
      footer={
        <>
          <Button variant="quiet" icon="back" onClick={back}>
            Back
          </Button>
          <Button variant="primary" icon="send" onClick={send} disabled={blocked}>
            {!picked ? 'Send' : asking ? `Checking ${picked.name}’s computer…` : `Send to ${picked.name}`}
          </Button>
        </>
      }
    >
      {takeOver.candidates.length ? (
        <div className={s.list} role="radiogroup" aria-label="Send a copy to">
          {takeOver.candidates.map((c) => {
            const on = c.peerId === picked?.peerId;
            const no = whyNot(c, checks[c.peerId]);
            // The reason's first part on the row ("bob has turned off work from friends"), all of it on hover.
            const line = c.why ? 'Needs a newer Beluga' : no ? no.split(' (')[0] : c.detail;
            return (
              <button key={c.peerId} type="button" role="radio" aria-checked={on} disabled={Boolean(no)} title={no} className={cx(s.item, s.pick, on && s.picked)} onClick={() => setWho(c.peerId)}>
                <Avatar name={c.name} id={c.peerId} size={24} />
                <span className={s.itemText}>
                  <span className={s.itemTitle}>{c.name}</span>
                  {line ? <span className={cx(s.itemDetail, no && !c.why && s.itemWarn)}>{line}</span> : null}
                </span>
                {on ? <Icon name="check" size={13} className={s.pickMark} /> : null}
              </button>
            );
          })}
        </div>
      ) : (
        <div className={s.empty}>No one to send it to yet. Add a friend, or have someone join your room with their agent.</div>
      )}
      <p className={s.sendWhat}>They get the latest branch, this chat and a handoff note.</p>
    </Sheet>
  );
}
