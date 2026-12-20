import { useEffect, useMemo, useState } from 'react';
import { parseDiff } from '@beluga/shared/diff-lines.js';
import type { CommitDetail as Detail, CommitFile } from '@beluga/workspaces/history.js';
import { Icon } from '../../components/Icon.js';
import { Button, Empty, IconButton, Tip, cx } from '../../components/ui.js';
import { quoteInBox } from '../../chat/message-menu.js';
import { useActions } from '../../lib/actions.js';
import { copyText } from '../../lib/copy.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { useMyAgentName } from '../../lib/agent-words.js';
import { openExternal } from '../../lib/system.js';
import { STATE, UnifiedDiff } from '../DiffView.js';
import { AuthorAvatar, type RefContext, RefPill } from './HistoryList.js';
import { commitPage, fullDate, pillsOf, plural, timeAgo } from './history-model.js';
import { useGitHub } from './use-history.js';
import d from '../diff.module.css';
import s from './history.module.css';

/** Diffs this small show opened; bigger commits list their files to open one by one. */
const OPEN_ALL_LINES = 600;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function useCommit(target: string, hash: string): { detail?: Detail; error?: string } {
  const api = useApi();
  const [state, setState] = useState<{ hash: string; detail?: Detail; error?: string }>({ hash });
  useEffect(() => {
    let alive = true;
    setState({ hash });
    api.git.commit(target, hash).then(
      (detail) => alive && setState({ hash, detail }),
      (err: unknown) => alive && setState({ hash, error: errorText(err) }),
    );
    return () => {
      alive = false;
    };
  }, [target, hash]);
  return state.hash === hash ? state : {};
}

function FileDiff({ file, open, onToggle }: { file: CommitFile; open: boolean; onToggle: () => void }) {
  const st = STATE[file.state];
  const lines = useMemo(() => (open && file.diff ? parseDiff(file.diff) : []), [open, file.diff]);
  const name = file.path.split('/').pop() ?? file.path;
  const dir = file.path.slice(0, file.path.length - name.length).replace(/\/$/, '');
  return (
    <div className={s.file}>
      <button type="button" className={s.fileHead} aria-expanded={open} onClick={onToggle} title={file.from ? `${file.from} → ${file.path}` : file.path}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} className={s.fileChevron} />
        <span className={cx(d.letter, st.tone)}>{st.letter}</span>
        <span className={s.fileName}>
          {name}
          {dir ? <span className={s.fileDir}>{dir}</span> : null}
          {file.from ? <span className={s.fileDir}>from {file.from}</span> : null}
        </span>
        <span className={s.fileCounts}>
          {file.binary ? <span className={s.dim}>binary</span> : null}
          {file.added ? <span className={d.add}>+{file.added}</span> : null}
          {file.removed ? <span className={d.del}>−{file.removed}</span> : null}
        </span>
      </button>
      {open ? (
        <div className={cx(s.fileBody, d.code, 'selectable')}>
          {file.binary ? <div className={s.dimPad}>A binary file: no text to compare.</div> : file.diff ? lines.length ? <UnifiedDiff lines={lines} compact /> : <div className={s.dimPad}>Only the file’s mode or name changed.</div> : <div className={s.dimPad}>Too big to show here.</div>}
        </div>
      ) : null}
    </div>
  );
}

export interface CommitDetailProps {
  /** A project id or worktree id (whose history this is). */
  readonly target: string;
  readonly projectId: string;
  readonly hash: string;
  readonly refs: RefContext;
  /** Go to another commit (a parent). */
  readonly onSelect: (hash: string) => void;
  /** The panel: back to the list. The page: close the detail. */
  readonly onClose: () => void;
  readonly compact?: boolean;
}

/** One commit: its message, who and when, its parents, what it changed (with the diffs), and what to do with it. */
export function CommitDetail({ target, projectId, hash, refs, onSelect, onClose, compact }: CommitDetailProps) {
  const { detail, error } = useCommit(target, hash);
  // A Plastic project has changesets with a number, where git has commits with a hash (B2-83).
  const plastic = useApp((st) => Boolean(st.projects.find((p) => p.id === projectId)?.plastic?.native));
  const one = plastic ? 'changeset' : 'commit';
  const agent = useMyAgentName();
  const { client, ui } = useBeluga();
  const api = useApi();
  const actions = useActions();
  const { state: gh } = useGitHub(projectId);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [allOpen, setAllOpen] = useState<boolean>();
  const [starting, setStarting] = useState(false);
  // What a press here did, shown on the spot: the Mac draws no toasts.
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState<string>();
  // Label This Changeset…: the name being typed (undefined: the box is closed) and the labels made here.
  const [label, setLabel] = useState<string>();
  const [labelling, setLabelling] = useState(false);
  const [made, setMade] = useState<readonly string[]>([]);
  useEffect(() => {
    setOpened(new Set());
    setAllOpen(undefined);
    setLabel(undefined);
    setMade([]);
  }, [hash]);

  if (error) return <Empty icon="alert" title={`Couldn’t read this ${one}`} detail={error} />;
  if (!detail) return <div className={s.dimPad}>Loading the {one}…</div>;
  const c = detail.commit;
  const totals = detail.files.reduce((t, f) => ({ add: t.add + f.added, del: t.del + f.removed }), { add: 0, del: 0 });
  const small = totals.add + totals.del <= OPEN_ALL_LINES && detail.files.length <= 12;
  const isOpen = (f: CommitFile): boolean => (opened.has(f.path) ? !(allOpen ?? small) : (allOpen ?? small));
  const toggle = (f: CommitFile): void => setOpened((set) => (set.has(f.path) ? new Set([...set].filter((p) => p !== f.path)) : new Set([...set, f.path])));
  const pills = pillsOf([...c.refs, ...made.filter((n) => !c.refs.some((r) => r.name === n)).map((name) => ({ name, kind: 'tag' as const }))], refs);
  const makeLabel = (): void => {
    const name = label?.trim();
    if (!name || labelling) return;
    setLabelling(true);
    setFailed(undefined);
    void api.git
      .label(target, c.hash, name)
      .then(() => (setMade((m) => [...m, name]), setLabel(undefined)))
      .catch((err: unknown) => setFailed(`Couldn’t label ${c.short}: ${errorText(err)}`))
      .finally(() => setLabelling(false));
  };
  const copy = (): void =>
    void copyText(c.hash).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  const ws = target !== projectId ? target : undefined;
  const askClaude = (): void => {
    if (ws) {
      actions.run({ type: 'open_ws', id: ws, tab: 'chat' });
      setTimeout(() => quoteInBox(ui, `${c.short} ${c.subject}`, `About this ${one}: `), 60);
      return;
    }
    void api.workspaces.startChat(projectId, `Explain ${one} ${c.short} (“${c.subject}” by ${c.author.name}, ${fullDate(c.date)}): what it changed and why, and anything risky in it.`);
  };
  const startHere = (): void => {
    if (starting) return;
    setStarting(true);
    setFailed(undefined);
    void api.git
      .worktreeAt(projectId, c.hash)
      .catch((err: unknown) => setFailed(`Couldn’t create the worktree: ${errorText(err)}`))
      .finally(() => setStarting(false));
  };
  const repo = gh?.kind === 'github' ? gh.repo : undefined;

  return (
    <article className={cx(s.detail, compact && s.detailCompact)} aria-label={`${plastic ? 'Changeset' : 'Commit'} ${c.short}`}>
      <div className={s.detailBar}>
        {compact ? (
          <Button size="small" variant="quiet" icon="back" onClick={onClose}>
            All Commits
          </Button>
        ) : (
          <span className={s.detailKicker}>{plastic ? 'Changeset' : 'Commit'}</span>
        )}
        <span className={s.flex} />
        <Tip label={plastic ? 'Copy the changeset number' : 'Copy the full hash'}>
          <button type="button" className={s.hashButton} onClick={copy}>
            {c.short}
            <Icon name="copy" size={11} />
          </button>
        </Tip>
        {compact ? null : <IconButton size="small" icon="x" label="Close" keys="Esc" onClick={onClose} />}
      </div>
      <div className={s.detailScroll}>
        <h2 className={cx(s.detailSubject, 'selectable')}>{c.subject}</h2>
        {pills.length ? (
          <div className={s.detailPills}>
            {pills.map((p) => (
              <RefPill key={`${p.tone}:${p.label}`} pill={p} />
            ))}
          </div>
        ) : null}
        {c.body ? <pre className={cx(s.body, 'selectable')}>{c.body}</pre> : null}
        <dl className={s.facts}>
          <dt>Author</dt>
          <dd className={s.factAuthor}>
            <AuthorAvatar name={c.author.name} email={c.author.email} size={20} />
            <span className="selectable">
              {c.author.name} <span className={s.dim}>{c.author.email}</span>
            </span>
          </dd>
          <dt>Date</dt>
          <dd>
            <time dateTime={new Date(c.date).toISOString()}>{fullDate(c.date)}</time> <span className={s.dim}>· {timeAgo(c.date)}</span>
          </dd>
          <dt>{c.parents.length > 1 ? 'Parents' : 'Parent'}</dt>
          <dd className={s.parents}>
            {c.parents.length ? (
              c.parents.map((p, i) => (
                <button key={p} type="button" className={s.parent} onClick={() => onSelect(p)} title={i === 0 ? 'The first parent (what this compares with)' : 'Merged in'}>
                  {p.slice(0, 7)}
                </button>
              ))
            ) : (
              <span className={s.dim}>None: the first {one}</span>
            )}
          </dd>
        </dl>
        <div className={s.detailActions}>
          <Button size="small" icon="copy" onClick={copy}>
            {copied ? 'Copied' : plastic ? 'Copy Number' : 'Copy Hash'}
          </Button>
          {repo ? (
            <Tip label={commitPage(repo.url, c.hash)}>
              <Button size="small" icon="external" onClick={() => void openExternal(commitPage(repo.url, c.hash))}>
                Show on GitHub
              </Button>
            </Tip>
          ) : null}
          <Tip label={ws ? 'Quote it in this worktree’s chat' : 'A questions-only chat in the main folder'}>
            <Button size="small" icon="claude" onClick={askClaude}>
              Ask {agent} About This {plastic ? 'Changeset' : 'Commit'}
            </Button>
          </Tip>
          <Tip label={`A new worktree on its own branch, starting at this ${one}`}>
            <Button size="small" icon="branch" disabled={starting} onClick={startHere}>
              {starting ? 'Starting…' : 'Start a Worktree Here'}
            </Button>
          </Tip>
          {plastic && label === undefined ? (
            <Tip label="A Plastic label on this changeset, for everyone on the repository">
              <Button size="small" icon="tag" onClick={() => setLabel('')}>
                Label This Changeset…
              </Button>
            </Tip>
          ) : null}
        </div>
        {plastic && label !== undefined ? (
          <form className={s.detailActions} onSubmit={(e) => (e.preventDefault(), makeLabel())}>
            <label className={s.search}>
              <input className="selectable" aria-label="Label name" placeholder="Label name, like v1.2" value={label} autoFocus spellCheck={false} maxLength={100} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setLabel(undefined))} />
            </label>
            <Button size="small" type="submit" disabled={labelling || !label.trim()}>
              {labelling ? 'Labelling…' : 'Label'}
            </Button>
            <Button size="small" variant="quiet" onClick={() => setLabel(undefined)}>
              Cancel
            </Button>
          </form>
        ) : null}
        {failed ? (
          <div className={s.dimPad} role="alert">
            {failed}
          </div>
        ) : null}
        <div className={s.filesHead}>
          <span className={s.filesTitle}>{plural(detail.files.length, 'file')} changed</span>
          <span className={d.add}>+{totals.add}</span>
          <span className={d.del}>−{totals.del}</span>
          {c.parents.length > 1 ? <span className={s.dim}>· compared with the first parent</span> : null}
          <span className={s.flex} />
          {detail.files.length ? (
            <Button size="small" variant="quiet" onClick={() => (setAllOpen(!(allOpen ?? small)), setOpened(new Set()))}>
              {(allOpen ?? small) ? 'Collapse All' : 'Expand All'}
            </Button>
          ) : null}
        </div>
        {detail.truncated ? <div className={s.note}>A big {one}: some diffs are left out here.</div> : null}
        <div className={s.files}>
          {detail.files.map((f) => (
            <FileDiff key={f.path} file={f} open={isOpen(f)} onToggle={() => toggle(f)} />
          ))}
          {!detail.files.length ? <div className={s.dimPad}>No file changes (an empty {one}, or a merge that changed nothing).</div> : null}
        </div>
      </div>
    </article>
  );
}
