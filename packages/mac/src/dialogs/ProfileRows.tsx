import { useRef, useState } from 'react';
import { Avatar, Button } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { useOwnNameField } from '../lib/use-own-name.js';
import { Row } from './settings-controls.js';
import s from './settings.module.css';

/**
 * Your name as you typed it (friends see it so); the room uses its handle (BLG-1229). The field
 * follows it until you type, and saves only what you typed (BLG-1469).
 */
export function NameRow() {
  const api = useApi();
  const nameField = useOwnNameField();
  const saveName = (): void => {
    const next = nameField.commit();
    if (next) void api.session.rename(next);
  };
  return (
    <Row label="Your name" detail="What friends see.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveName();
        }}
      >
        <input id="settings-name" aria-label="Your name" className={s.text} value={nameField.value} onChange={(e) => nameField.edit(e.target.value)} onBlur={saveName} />
      </form>
    </Row>
  );
}

/** Your profile picture: friends and people in your groups get it once and keep it (net/mesh/avatars.ts). */
export function PictureRow() {
  const api = useApi();
  const me = useApp((st) => st.network.self);
  const on = useApp((st) => st.network.enabled);
  const fallbackName = useApp((st) => st.self?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const run = (b64: string | null): void => {
    setBusy(true);
    setError(undefined);
    api.network['avatar.set'](b64).then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  };
  const pick = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      run(await squarePicture(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const detail = !on ? 'Turn on the Beluga network to share a picture.' : (error ?? 'Friends and people in your groups see it.');
  return (
    <Row label="Your picture" detail={detail}>
      <span className={s.pictureRow}>
        {me ? <Avatar name={me.name || fallbackName} id={me.peerId} size={32} /> : null}
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/heic" hidden onChange={(e) => void pick(e.target.files?.[0]).finally(() => (e.target.value = ''))} />
        <Button size="small" icon="image" disabled={!on || busy} onClick={() => input.current?.click()}>
          {me?.avatar ? 'Change…' : 'Choose…'}
        </Button>
        {me?.avatar ? (
          <Button size="small" variant="quiet" disabled={busy} onClick={() => run(null)}>
            Remove
          </Button>
        ) : null}
      </span>
    </Row>
  );
}

/** A picture cropped to its middle square and shrunk to 256 px, small enough to send (base64). */
async function squarePicture(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That picture couldn't be opened. Try a PNG or JPEG.");
  });
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(256, side);
  const g = canvas.getContext('2d');
  if (!g) throw new Error("That picture couldn't be drawn");
  g.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: string, quality: number): Promise<Blob | null> => new Promise((done) => canvas.toBlob(done, type, quality));
  // WebP where the browser writes it (WebKit doesn't: JPEG there), a little rougher until it fits.
  for (const quality of [0.88, 0.78, 0.65, 0.5]) {
    let blob = await encode('image/webp', quality);
    if (blob?.type !== 'image/webp') blob = await encode('image/jpeg', quality);
    if (blob && blob.size <= 90 * 1024) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin);
    }
  }
  throw new Error('That picture is too big to send, even shrunk');
}
