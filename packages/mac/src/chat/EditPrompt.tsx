import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { imageLinksIn } from '@beluga/shared/attachment-links.js';
import { splitStarters } from '@beluga/shared/starters.js';
import { Button, Segmented, Tip, cx } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import { usePrefs } from '../lib/prefs.js';
import { chordLabel } from '../lib/shortcuts-model.js';
import { MentionHighlighter } from './MentionHighlighter.js';
import { SentStarters } from './SentStarters.js';
import { sentParts } from './sent-parts.js';
import { useAttachments } from './use-attachments.js';
import c from './composer.module.css';
import s from './edit-prompt.module.css';

type Mode = 'here' | 'fork';

/** The choice you made last time, so a second edit starts there. */
let lastMode: Mode = 'here';

/**
 * A message you sent, open to edit in place (BLG-385). Sending asks where the edit goes: Rewind
 * Here (this conversation goes back to just before the message: what came after leaves the chat,
 * Claude forgets it, a worktree's files are as they were then) or New Fork (a new worktree or chat
 * from that point; this one stays as it is). One box, the choice in its bar, one ↩.
 *
 * What went with the message shows as in the message box (thumbnails, file chips), never as links:
 * take one out, or paste another. Its starter prompts go with it again as they were.
 */
export function EditPrompt({ wsId, lineId, text, worktree, onClose }: { wsId: string; lineId: string; text: string; worktree: boolean; onClose: () => void }) {
  const { client } = useBeluga();
  const prefs = usePrefs();
  const [parts] = useState(() => sentParts(text));
  // Until its pictures are back, one placed in the words shows as its "[image N]".
  const [draft, setDraftState] = useState(() => imageLinksIn(parts.words).reduceRight((out, l) => `${out.slice(0, l.start)}[${l.label}]${out.slice(l.end)}`, parts.words));
  const words = useRef(draft);
  const setDraft = (next: string): void => {
    words.current = next;
    setDraftState(next);
  };
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<Mode>(lastMode);
  const [busy, setBusy] = useState(false);
  // Why the last send didn't go: the daemon says it in a toast, which the Mac doesn't draw.
  const [failed, setFailed] = useState<string>();
  const box = useRef<HTMLTextAreaElement>(null);
  // Grows with what's written, the cursor at the end to start with.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);
  useLayoutEffect(() => {
    const el = box.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [ready]);
  const att = useAttachments({
    channel: `edit:${lineId}`,
    box,
    text: () => words.current,
    setText: (next, cursor) => {
      setDraft(next);
      requestAnimationFrame(() => box.current?.setSelectionRange(cursor, cursor));
    },
    finderDrops: false,
  });
  const latest = useRef(att);
  latest.current = att;
  // What went with it waits here again while the edit is open, and nowhere once it closes. Put back
  // once, whatever runs this effect again: a second pass would clear what the first one put back.
  const open = useRef(false);
  const started = useRef(false);
  useEffect(() => {
    open.current = true;
    const putBack = async (): Promise<void> => {
      const { restore, restoreFiles } = latest.current;
      // The placeholders on screen don't take the pictures' numbers.
      words.current = '';
      const inWords = await restore(parts.words);
      words.current = inWords;
      await restore(parts.images.join(' '));
      restoreFiles(parts.files, parts.pastes);
      if (!open.current) return latest.current.clear();
      setDraft(inWords);
      setReady(true);
    };
    if (!started.current) {
      started.current = true;
      void putBack();
    }
    return () => {
      open.current = false;
      latest.current.clear();
    };
  }, [parts]);
  const canSend = ready && !busy && Boolean(draft.trim() || att.images.length || att.files.length);
  /** The edited message as it goes: its words, the attachments still here, its starter prompts. */
  const message = async (): Promise<string> => {
    const { text: typed, images, shown, putBack } = att.take(words.current.trim());
    // They stay in view until it went (closing clears them).
    putBack();
    const full = images.length ? await client.api.attachments.expand(typed, `ws:${wsId}`, [...(await att.saved(images))], [...shown]) : typed;
    // A command goes as it is: words after it would be its arguments.
    return full.startsWith('/') ? full : full + parts.starters;
  };
  const send = async (): Promise<void> => {
    if (!canSend) return;
    // A long paste still being kept as a file: this goes once it is.
    if (att.whenSaved(() => void sendLatest.current())) return;
    lastMode = mode;
    setBusy(true);
    setFailed(undefined);
    const before = client.store.getState().toast?.id;
    try {
      const went = await client.api.workspaces.editPrompt(wsId, lineId, await message(), mode);
      if (went) return onClose();
      const said = client.store.getState().toast;
      const why = said && said.id !== before && (said.level === 'warn' || said.level === 'error') ? said.text : 'It didn’t go: try again.';
      setFailed(why);
      // A rewind refused because work after it is merged: Fork is the way on, one press away.
      if (mode === 'here' && /fork from that message/i.test(why)) setMode('fork');
    } catch (err) {
      setFailed(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const sendLatest = useRef(send);
  sendLatest.current = send;
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (att.onRefKey(e)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      return onClose();
    }
    if (e.key !== 'Enter') return;
    const modKey = e.metaKey || e.ctrlKey;
    if (!(prefs.sendWith === 'enter' ? !e.shiftKey && !modKey : modKey)) return;
    e.preventDefault();
    void send();
  };
  const note =
    mode === 'here'
      ? worktree
        ? 'What came after this goes, and the files go back to how they were then.'
        : 'What came after this goes, and your agent forgets it.'
      : worktree
        ? 'Goes on in a new worktree from this point. This one stays as it is.'
        : 'Goes on in a new chat from this point. This one stays as it is.';
  const { starters } = splitStarters(text);
  const keys = prefs.sendWith === 'enter' ? '↩' : chordLabel('Cmd+Enter');
  return (
    <div className={cx(s.edit, busy && s.busy)} data-edit-prompt="" {...att.dropProps}>
      {att.waiting}
      <div className={c.inputWrap}>
        {/* An image placed in the words is drawn as its chip, as in the message box. */}
        <MentionHighlighter text={draft} input={box} className={s.input ?? ''} />
        <textarea
          ref={box}
          className={cx(s.input, c.overHighlight, 'selectable')}
          aria-label="Edit your message"
          value={draft}
          rows={1}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={att.onPaste}
          onKeyDown={onKey}
          disabled={busy}
          readOnly={!ready}
          spellCheck
        />
      </div>
      {starters.length ? (
        <div className={s.starters}>
          <SentStarters starters={starters} />
        </div>
      ) : null}
      <div className={s.bar}>
        <Segmented<Mode> size="small"
          label="Where the edit goes"
          value={mode}
          onChange={(m) => {
            setMode(m);
            setFailed(undefined);
            box.current?.focus();
          }}
          options={[
            { value: 'here', label: 'Rewind Here', icon: 'back', hint: worktree ? 'This conversation goes back to this message, and its files too' : 'This conversation goes back to this message' },
            { value: 'fork', label: 'New Fork', icon: 'branch', hint: worktree ? 'A new worktree from this point, files as they were then' : 'A new chat from this point' },
          ]}
        />
        {failed ? (
          <span className={s.note} role="alert">
            {failed}
          </span>
        ) : (
          <span className={s.note}>{note}</span>
        )}
        <span className={s.actions}>
          <Tip label="Keep the message as it was" keys="esc">
            <Button size="small" variant="quiet" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
          </Tip>
          <Tip label={mode === 'here' ? 'Rewind and send' : 'Fork and send'} keys={keys}>
            <Button size="small" variant="primary" icon="send" onClick={() => void send()} disabled={!canSend}>
              {mode === 'here' ? 'Rewind' : 'Fork'}
            </Button>
          </Tip>
        </span>
      </div>
    </div>
  );
}
