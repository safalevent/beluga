import { useEffect, useState } from 'react';
import type { Location } from '@beluga/core/store.js';
import { baseName } from '@beluga/shared/os-path.js';
import { Icon } from '../components/Icon.js';
import { VideoPlayer } from '../components/VideoPlayer.js';
import { useFileVersion, useImageUrl } from '../components/markdown/MdImage.js';
import { Button, cx } from '../components/ui.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { openWithDefaultApp } from '../lib/files.js';
import { imageGone } from './images.js';
import s from './images.module.css';

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * A video a message shows by its path (`![Clip](/…/clip.mp4)`): its name with a play mark, and the
 * player in its place once clicked. Read only then: a video is whole in memory while it plays.
 */
export function ChatVideo({ path, alt }: { readonly path: string; readonly alt: string }) {
  const [playing, setPlaying] = useState(false);
  const name = alt.trim() || baseName(path);
  if (playing) return <Playing path={path} name={name} />;
  return (
    <button type="button" className={cx(s.thumb, s.video)} aria-label={`Play ${name}`} title={path} onClick={() => setPlaying(true)}>
      <Icon name="play" size={16} />
      <span>{name}</span>
    </button>
  );
}

function Playing({ path, name }: { readonly path: string; readonly name: string }) {
  const { client } = useBeluga();
  const [at, setAt] = useState<Location>();
  const [lost, setLost] = useState<string>();
  useEffect(() => {
    let alive = true;
    client.api.session.localLocation(path, false).then(
      (l) => alive && setAt(l),
      (err: unknown) => alive && setLost(errorText(err)),
    );
    return () => {
      alive = false;
    };
  }, [client, path]);
  const version = useFileVersion(at);
  const { url, error = lost } = useImageUrl(version === undefined ? undefined : at, version);
  const open = (
    <Button size="small" icon="share" onClick={() => void openWithDefaultApp(client, path).catch((err: unknown) => toast(client, `Couldn't open the video: ${errorText(err)}`, 'error'))}>
      Open
    </Button>
  );
  if (error) {
    const gone = imageGone(error);
    return (
      <span className={cx(s.thumb, s.failed)} role="img" aria-label={`${name}: can’t play`} title={path}>
        <span>{gone ? 'Video not found' : /too large/i.test(error) ? 'Too big to play here' : 'Video unavailable'}</span>
        {gone ? null : open}
      </span>
    );
  }
  if (!url) return <span className={cx(s.thumb, s.video, s.loading)}>{name}</span>;
  return (
    <div className={s.playing}>
      <VideoPlayer url={url} name={name} fallback={open} />
    </div>
  );
}
