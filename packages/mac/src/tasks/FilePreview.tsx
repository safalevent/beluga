import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import type { Location } from '@beluga/core/store.js';
import type { TaskFile } from '@beluga/core/board/model.js';
import { Icon } from '../components/Icon.js';
import { Button, IconButton, cx } from '../components/ui.js';
import { SCROLL_ROOT } from '../components/markdown/md-dom.js';
import { useActions } from '../lib/actions.js';
import { openWithDefaultApp } from '../lib/files.js';
import { useBeluga } from '../lib/beluga.js';
import { ChangedFileView } from '../views/ChangedFile.js';
import r from '../views/reader/reader.module.css';
import s from './file-preview.module.css';

/**
 * A file added to a task, read over the page you're on (a log, Markdown, code, a picture, a
 * PDF): it opens at once with "Opening…", and Show in Files (or ⌘-click on the file) goes to the
 * Files view instead. Read on its own like a changed file, so the Files view's open file stays put.
 */

/** A file that isn't there any more (its worktree went before it was kept): said calmly, never as an error. */
export const isMissing = (error: string): boolean => /ENOENT|no such file|not found|isn.t there/i.test(error);

/** What shows where a task's file was, once it's gone. */
export function FileGone({ className }: { className?: string }) {
  return (
    <div className={cx(s.gone, className)} role="note">
      <Icon name="file" size={14} />
      <span>File is gone</span>
    </div>
  );
}

/** Load the reader ahead of the click (hovering a file), so opening it is only reading the file. */
export const preloadReader = (): void => void import('../views/reader/FileReader.js');

export function FilePreview({ file, onClose }: { file: TaskFile & { path: string }; onClose: () => void }) {
  const { client } = useBeluga();
  const actions = useActions();
  const [at, setAt] = useState<Location>();
  const [error, setError] = useState<string>();
  const gone = Boolean(file.gone) || (error !== undefined && isMissing(error));
  useEffect(() => {
    // Known to be gone: nothing to ask for.
    if (file.gone) return;
    let alive = true;
    client.api.session.localLocation(file.path, false).then(
      (loc) => alive && setAt(loc),
      (err: unknown) => alive && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      alive = false;
    };
  }, [client, file.path, file.gone]);
  const showInFiles = (): void => {
    onClose();
    actions.openLink({ kind: 'local', path: file.path, dir: false });
  };
  return (
    <Dialog.Root open onOpenChange={(v) => (v ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content className={s.sheet} aria-describedby={undefined} onOpenAutoFocus={(e) => e.preventDefault()}>
          <header className={s.head}>
            <Icon name="file" size={14} />
            <div className={s.names}>
              <Dialog.Title className={s.title}>{file.title}</Dialog.Title>
              <span className={s.path} title={file.path}>
                {file.path}
              </span>
            </div>
            {gone ? null : (
              <>
                <Button size="small" variant="quiet" icon="folder" onClick={showInFiles}>
                  Show in Files
                </Button>
                <Button size="small" variant="quiet" icon="external" onClick={() => void openWithDefaultApp(client, file.path)}>
                  Open in Editor
                </Button>
              </>
            )}
            <Dialog.Close asChild>
              <IconButton size="small" icon="x" label="Close" keys="Esc" />
            </Dialog.Close>
          </header>
          <div className={cx(s.body, 'selectable')} tabIndex={0} role="region" aria-label={file.title} {...{ [SCROLL_ROOT]: '' }}>
            {gone ? <FileGone className={s.goneLarge} /> : error ? <div className={r.opening}>Can’t open this file: {error}</div> : at ? <ChangedFileView at={at} variant="panel" version={file.at} /> : <div className={r.opening}>Opening…</div>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
