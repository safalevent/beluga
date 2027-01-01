import { type MouseEvent, useState } from 'react';
import { type Issue, type TaskFile, STATUS_INFO, blocking, childrenOf, issueById, progressOf, taskFiles } from '@beluga/core/board/model.js';
import { Thumb } from '../chat/ChatImages.js';
import { localImage } from '../chat/md-images.js';
import { Icon } from '../components/Icon.js';
import { IconButton, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { inApp, webServed } from '../lib/boot.js';
import { AssigneeMark, StatusIcon } from './marks.js';
import { FileGone, FilePreview, preloadReader } from './FilePreview.js';
import { TaskPicker } from './pickers.js';
import { ago } from './tasks-model.js';
import { formatBytes } from '@beluga/shared/format.js';
import { useBoard, useSelfId, useSolo, useTaskActions } from './use-tasks.js';
import t from './tasks.module.css';
import { primaryKey, primaryLabel } from '../lib/shortcuts-model.js';

/** A task page's lists: its sub-tasks, what waits on what and the files added for the work. */

function TaskLine({ issue, onRemove, removeLabel }: { issue: Issue; onRemove?: () => void; removeLabel?: string }) {
  const selfId = useSelfId();
  const solo = useSolo(issue.projectId);
  const { open } = useTaskActions();
  return (
    <li className={t.line}>
      <button type="button" className={t.lineMain} onClick={() => open(issue)}>
        <StatusIcon status={issue.status} labelled />
        <span className={t.key}>{issue.key}</span>
        <span className={cx(t.lineTitle, !STATUS_INFO[issue.status].open && t.titleClosed)}>{issue.title}</span>
      </button>
      {solo ? null : <AssigneeMark assignee={issue.assignee} selfId={selfId} size={16} />}
      {onRemove ? <IconButton size="small" icon="x" label={removeLabel ?? 'Remove'} className={t.lineRemove} onClick={onRemove} /> : null}
    </li>
  );
}

export function SubTasks({ issue }: { issue: Issue }) {
  const board = useBoard();
  const { api, act } = useTaskActions();
  const kids = childrenOf(board, issue);
  const progress = progressOf(board, issue);
  const [title, setTitle] = useState('');
  const add = async (): Promise<void> => {
    const text = title.trim();
    if (!text) return;
    if (await act(() => api.create({ projectId: issue.projectId, title: text, parent: issue.id, status: issue.status === 'backlog' ? 'backlog' : 'todo' }))) setTitle('');
  };
  return (
    <section className={t.block} aria-label="Sub-tasks">
      <header className={t.blockHead}>
        <h3 className={t.sectionTitle}>Sub-tasks</h3>
        {progress.total ? (
          <span className={cx(t.sectionCount, progress.done === progress.total && t.sectionCountDone)}>
            {progress.done} of {progress.total}
          </span>
        ) : null}
      </header>
      {kids.length ? (
        <ul className={t.lines}>
          {kids.map((k) => (
            <TaskLine key={k.id} issue={k} onRemove={() => void act(() => api.update(k.id, { parent: null }))} removeLabel="Make It a Task of Its Own" />
          ))}
        </ul>
      ) : null}
      <div className={t.addLine}>
        <Icon name="plus" size={12} />
        <input
          value={title}
          placeholder="Add a sub-task"
          aria-label="New sub-task"
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void add();
            } else if (e.key === 'Escape') setTitle('');
          }}
        />
      </div>
    </section>
  );
}

/** Blocked by, blocks, related: each a list with + to add (a task picker) and ✕ to take back. */
export function Relations({ issue }: { issue: Issue }) {
  const board = useBoard();
  const { api, act } = useTaskActions();
  const blockers = issue.blockedBy.map((id) => issueById(board, id)).filter((i): i is Issue => Boolean(i));
  const waiting = blocking(board, issue);
  const related = issue.related.map((id) => issueById(board, id)).filter((i): i is Issue => Boolean(i));
  const others = board.issues.filter((i) => i.id !== issue.id);
  const groups = [
    { rel: 'blocked_by' as const, title: 'Blocked by', items: blockers, hint: 'Tasks that must be done first' },
    { rel: 'blocks' as const, title: 'Blocks', items: waiting, hint: 'Tasks waiting on this one' },
    { rel: 'related' as const, title: 'Related', items: related, hint: 'Worth knowing about' },
  ];
  return (
    <section className={t.block} aria-label="Relations">
      <div className={t.relations}>
        {groups.map((g) => (
          <div key={g.rel} className={t.relation}>
            <header className={t.blockHead}>
              <h3 className={t.sectionTitle}>{g.title}</h3>
              <TaskPicker label={`Add to ${g.title}`} candidates={others.filter((o) => !g.items.some((x) => x.id === o.id))} onPick={(other) => void act(() => api.relate(issue.id, g.rel, other.id, true))} align="end">
                <IconButton size="small" icon="plus" label={`Add: ${g.hint}`} />
              </TaskPicker>
            </header>
            {g.items.length ? (
              <ul className={t.lines}>
                {g.items.map((other) => (
                  <TaskLine key={other.id} issue={other} onRemove={() => void act(() => api.relate(issue.id, g.rel, other.id, false))} removeLabel={`Remove from ${g.title}`} />
                ))}
              </ul>
            ) : (
              <div className={t.relationEmpty}>{g.hint}</div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Files for a task: the Open panel; in a page the web port served, the browser's picker, uploaded to the server. */
async function pickFiles(title: string, multiple = false, failed: (why: Error) => void = () => undefined): Promise<string[]> {
  if (!inApp()) {
    if (!webServed()) return [];
    const { chooseLocalFiles, uploadFiles } = await import('../lib/web-files.js');
    const sent = await uploadFiles(await chooseLocalFiles({ multiple }), (file, err) => failed(new Error(`Couldn’t upload ${file.name}: ${err instanceof Error ? err.message : String(err)}`)));
    return sent.map((u) => u.path);
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ multiple, title });
  return picked === null ? [] : Array.isArray(picked) ? picked : [picked];
}

const IMAGE = /\.(png|jpe?g|gif|webp|heic|svg)$/i;

/**
 * Files someone added for the work (dropped on the task, its card or its row, or picked with +):
 * Beluga keeps a copy, they open in place, and the Claude doing the task gets their paths.
 */
export function FilesList({ issue }: { issue: Issue }) {
  const { api, act } = useTaskActions();
  const files = taskFiles(issue);
  const add = async (): Promise<void> => {
    for (const path of await pickFiles('Add files to this task', true, (why) => void act(() => Promise.reject(why)))) {
      const name = path.split('/').pop() ?? path;
      await act(() => api.addProof(issue.id, { kind: IMAGE.test(path) ? 'image' : 'file', title: name.slice(0, 120), path, context: true }));
    }
  };
  return (
    <section className={t.block} aria-label="Files">
      <header className={t.blockHead}>
        <h3 className={t.sectionTitle}>Files</h3>
        {files.length ? <span className={t.sectionCount}>{files.length}</span> : null}
        <span className={t.grow} />
        {inApp() || webServed() ? <IconButton size="small" icon="plus" label="Add Files" onClick={() => void add()} /> : null}
      </header>
      {files.length ? (
        <FileItems issue={issue} items={files} />
      ) : (
        <div className={t.relationEmpty}>{inApp() || webServed() ? 'Drop files here, or on the task’s card, for the work to use. Your agent gets them too.' : 'Files added for the work show here.'}</div>
      )}
    </section>
  );
}

/** A task's files, newest first. */
function FileItems({ issue, items }: { issue: Issue; items: readonly TaskFile[] }) {
  const { api, act } = useTaskActions();
  // A gone file isn't asked for (it would only fail): it shows as gone, and the lightbox skips it.
  const images = items.filter((p) => p.kind === 'image' && p.path && !p.gone).map((p) => localImage(p.path!, p.title));
  return (
    <div className={t.files}>
      {items
        .slice()
        .reverse()
        .map((p) => (
          <FileItem key={p.id} file={p} images={images} onRemove={() => void act(() => api.removeProof(issue.id, p.id))} />
        ))}
    </div>
  );
}

function FileItem({ file, images, onRemove }: { file: TaskFile; images: ReturnType<typeof localImage>[]; onRemove: () => void }) {
  const actions = useActions();
  const [preview, setPreview] = useState(false);
  const by = `${file.by.kind === 'claude' ? 'Agent' : file.by.kind === 'person' ? file.by.name : 'Beluga'} · ${ago(file.at)}`;
  const remove = <IconButton size="small" icon="x" label={`Remove ${file.title}`} className={t.fileRemove} onClick={onRemove} />;
  if ((file.kind === 'image' || file.kind === 'file') && file.gone && (file.path || file.bytes !== undefined)) {
    // Let go when its task was archived (it says how big it was), or removed with its worktree before it was kept.
    const why = file.bytes !== undefined ? `Let go when the task was archived (it was ${formatBytes(file.bytes)})` : `${file.from ?? file.path}: removed with its worktree before Beluga kept a copy`;
    return (
      <figure className={file.kind === 'image' ? t.fileItem : cx(t.fileItem, t.fileCard)}>
        {file.kind === 'image' ? <FileGone /> : null}
        <figcaption className={t.fileCaption}>
          <Tip label={why}>
            <span className={t.fileTitle}>{file.kind === 'image' ? file.title : `${file.title} · ${file.bytes !== undefined ? 'Let go when archived' : 'File is gone'}`}</span>
          </Tip>
          {remove}
        </figcaption>
      </figure>
    );
  }
  if (file.kind === 'image' && file.path) {
    const index = images.findIndex((i) => i.local === file.path);
    return (
      <figure className={t.fileItem}>
        <div className={t.filePicture}>
          <Thumb image={images[index] ?? localImage(file.path, file.title)} all={images} index={Math.max(0, index)} tiled />
        </div>
        <figcaption className={t.fileCaption}>
          {file.thumb ? (
            <Tip label={`Kept small when the task was archived (the full one was ${formatBytes(file.bytes ?? 0)})`}>
              <span className={t.fileTitle}>{file.title} · kept small</span>
            </Tip>
          ) : (
            <span className={t.fileTitle}>{file.title}</span>
          )}
          {remove}
        </figcaption>
      </figure>
    );
  }
  const path = file.path;
  // A file opens over this page at once; ⌘-click shows it in the Files view (as it used to).
  const open = (e: MouseEvent): void => {
    if (path && primaryKey(e)) actions.openLink({ kind: 'local', path, dir: false });
    else if (path) setPreview(true);
  };
  return (
    <figure className={cx(t.fileItem, t.fileCard)}>
      {preview && path ? <FilePreview file={{ ...file, path }} onClose={() => setPreview(false)} /> : null}
      <Tip label={path ? `${path} · ${primaryLabel()}-click to show in Files` : file.title}>
        <button type="button" className={t.fileLink} onClick={open} onPointerEnter={path ? preloadReader : undefined}>
          <Icon name="file" size={14} />
          <span className={t.fileTitle}>{file.title}</span>
        </button>
      </Tip>
      <figcaption className={t.fileCaption}>
        <span>{by}</span>
        {remove}
      </figcaption>
    </figure>
  );
}
