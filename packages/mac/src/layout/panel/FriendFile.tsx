import { useState } from 'react';
import type { Location } from '@beluga/core/store.js';
import { formatBytes } from '@beluga/shared/format.js';
import { Button, Empty } from '../../components/ui.js';
import { useImageUrl } from '../../components/markdown/MdImage.js';
import { ChangedFileView } from '../../views/ChangedFile.js';
import { type ScratchEntry, fileKind } from './scratch-model.js';
import k from './scratch.module.css';

/**
 * A file in a friend's Scratch, over the link (BLG-1970). A picture shows as a small preview their
 * computer makes, and the original comes when you ask for it. A video or a PDF comes only on a click.
 */

/** Whether a friend's file is shown this way: text and web pages are small, and read as your own are. */
export const waitsForClick = (path: string): boolean => ['image', 'video', 'pdf'].includes(fileKind(path));

export function FriendFile({ at, file, onFull }: { at: Location; file: ScratchEntry; onFull: () => void }) {
  return fileKind(file.path) === 'image' ? <Picture at={at} file={file} onFull={onFull} /> : <OnClick at={at} file={file} />;
}

function Picture({ at, file, onFull }: { at: Location; file: ScratchEntry; onFull: () => void }) {
  const [again, setAgain] = useState(0);
  const { url, error } = useImageUrl(at, file.mtime, true, again);
  const name = file.path.split('/').pop() ?? file.path;
  if (error) return <Empty icon="alert" title="Can’t load this picture" detail={error} action={<Button size="small" icon="refresh" onClick={() => setAgain((n) => n + 1)}>Try Again</Button>} />;
  if (!url) return <p className={k.viewEmpty} role="status">Loading a small preview…</p>;
  return (
    <div className={k.friendPicture}>
      <img src={url} alt={name} draggable={false} />
      <Button size="small" icon="expand" onClick={onFull}>{`Open the Original (${formatBytes(file.size)})`}</Button>
    </div>
  );
}

function OnClick({ at, file }: { at: Location; file: ScratchEntry }) {
  const [wanted, setWanted] = useState(false);
  if (wanted) return <ChangedFileView at={at} variant="panel" version={file.mtime} />;
  const video = fileKind(file.path) === 'video';
  return <Empty icon={video ? 'play' : 'file'} title={video ? 'A video on their computer' : 'A PDF on their computer'} detail="It loads when you ask for it." action={<Button size="small" icon="download" onClick={() => setWanted(true)}>{`Load It (${formatBytes(file.size)})`}</Button>} />;
}
