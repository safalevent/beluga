import { type ReactNode, useEffect, useState } from 'react';
import { mutedChat } from '@beluga/core/triage/facts.js';
import { triageKey } from '@beluga/core/triage/model.js';
import { Button, Dot, Tip, cx } from '../components/ui.js';
import { toast, useApp, useBeluga } from '../lib/beluga.js';
import { sameFields } from '../lib/stable.js';
import { askCardMode, chipWords } from './ask-card-model.js';
import s from './attention.module.css';

interface GateProps {
  /** The conversation whose mute counts (a plan's and a thread's too: core/triage/model.ts › triageKey). */
  readonly channel: string;
  /** How many asks the cards hold. */
  readonly waiting: number;
  /** Who asks, on the chip, when it isn't the conversation itself ("in threads"). */
  readonly from?: string;
  readonly className?: string;
  /** The cards. `button` goes in each card's head: Mute, or Hide for cards opened from the chip. */
  readonly children: (button: ReactNode, opened: boolean) => ReactNode;
}

/**
 * The cards of a conversation's asks, or the chip in their place (BLG-76): with the card off in
 * Settings › Notifications, or the conversation muted. Show opens the cards until they're answered
 * or you leave; a muted conversation's chip has Unmute. The chat's own asks (Attention.tsx), its
 * threads' (threads/ThreadAsks.tsx) and a plan's (plans/PlanChat.tsx) all go through it.
 */
export function AskGate(props: GateProps) {
  // Another conversation starts with its chip again.
  return <Gate key={props.channel} {...props} />;
}

export const useMutedChat = (channel: string): boolean => useApp((st) => mutedChat(st, channel));

function Gate({ channel, waiting, from, className, children }: GateProps) {
  const { client } = useBeluga();
  const { cardOn, muted, key } = useApp((st) => ({ cardOn: st.prefs.notify.askCard !== false, muted: mutedChat(st, channel), key: triageKey(st, channel) }), sameFields);
  const [opened, setOpened] = useState(false);
  // All answered: the next ask starts as the chip.
  useEffect(() => {
    if (!waiting) setOpened(false);
  }, [waiting]);
  const run = (what: Promise<unknown>): void => void what.catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
  const setMuted = (on: boolean): void => {
    setOpened(false);
    run(on ? client.api.triage.mute(channel) : client.api.triage.unmute(channel));
  };
  const mode = askCardMode({ waiting, cardOn, muted, opened });
  if (mode === 'none') return null;
  if (mode === 'chip') {
    return (
      <div className={cx(s.chip, className)} role="status" aria-label="Asks waiting">
        <Dot tone="warn" />
        <span className={s.chipText}>{chipWords(waiting, muted, from)}</span>
        <Button size="small" variant="quiet" onClick={() => setOpened(true)}>
          Show
        </Button>
        {muted ? (
          <Button size="small" variant="quiet" onClick={() => setMuted(false)}>
            Unmute
          </Button>
        ) : null}
      </div>
    );
  }
  const fromChip = !cardOn || muted;
  const button = fromChip ? (
    <Button size="small" variant="quiet" onClick={() => setOpened(false)}>
      Hide
    </Button>
  ) : key ? (
    <Tip label={`Hide what this ${key.startsWith('plan:') ? 'plan' : 'chat'} asks, and keep it quiet, until you unmute it`}>
      <Button size="small" variant="quiet" onClick={() => setMuted(true)}>
        Mute
      </Button>
    </Tip>
  ) : null;
  return <>{children(button, fromChip)}</>;
}
