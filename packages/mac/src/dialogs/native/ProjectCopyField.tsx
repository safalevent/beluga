import { type ReactNode, useEffect, useState } from 'react';
import { pickCopy } from '@beluga/shared/copy-choice.js';
import { formatBytes } from '@beluga/shared/format.js';
import { COPY_MODES, COPY_MODE_LABEL, type CopyChoice, type CopyMode, type CopySource } from '@beluga/shared/worktree-copy.js';
import { Field, Popup, SourceTag } from '../../components/FormSheet.js';
import { useApi } from '../../lib/beluga.js';
import r from './room.module.css';
import { openSheet } from '../../lib/sheets.js';

const SOURCE: Record<CopySource, { label: string; tone: 'team' | 'mine' | 'guess'; detail: string }> = {
  yours: { label: 'Your settings', tone: 'mine', detail: 'Only you have it, for this project' },
  'beluga.json': { label: 'beluga.json', tone: 'team', detail: 'Shared with everyone on the project' },
  'klaud.json': { label: 'klaud.json', tone: 'team', detail: 'Shared with everyone on the project' },
  default: { label: 'Built-in', tone: 'guess', detail: 'Beluga decides from the project’s size and the space that’s free' },
};

const DETAIL: Record<CopyMode, string> = {
  auto: 'Beluga picks from its size and the space that’s free',
  full: 'A fresh checkout each time',
  instant: 'Cloned from the main folder in seconds, sharing its space, as clean as a full copy',
  cached: 'Cloned with everything git ignores too: imported assets, builds, data',
  lean: 'Without the heavy asset folders, made in seconds; the engine can’t open it',
  turns: 'No worktrees: tasks take turns in the main folder, one at a time',
};
type GitPlace = 'outside' | 'folder';
const GIT_PLACES: ReadonlyArray<{ value: GitPlace; label: string; description: string; icon: 'folder' | 'archive' }> = [
  { value: 'outside', label: 'Outside the project', description: 'Beluga keeps git in its own folder. Nothing is added to the project folder.', icon: 'archive' },
  { value: 'folder', label: 'In the project folder', description: 'The project folder gets a .git folder. Pick this to use git there yourself.', icon: 'folder' },
];
const ICON = { auto: 'sparkles', full: 'branch', instant: 'bolt', cached: 'archive', lean: 'outline', turns: 'rows' } as const;

export interface CopyFields {
  readonly fields: ReactNode;
  readonly changed: boolean;
  readonly save: (team: boolean) => void;
}

/**
 * How a project's new worktrees are made (BLG-1051), in Project Settings › General: Automatic, a
 * full copy or an instant copy, with one sentence under it saying what that does for this project
 * and why (its size, how long a full copy takes, the space that's free), worked out as you pick.
 */
export function useCopyField(project: { readonly id: string; readonly plastic?: unknown; readonly gitOutside?: true } | undefined, team: boolean): CopyFields {
  const api = useApi();
  // A Plastic project: its git in Beluga's folder or in the project folder.
  const gitNow: GitPlace = project?.gitOutside ? 'outside' : 'folder';
  const [gitPlace, setGitPlace] = useState<GitPlace>(gitNow);
  const [choice, setChoice] = useState<CopyChoice | undefined>();
  const [mode, setMode] = useState<CopyMode | undefined>();
  const id = project?.id;
  useEffect(() => {
    if (!id) return;
    let alive = true;
    api.projects.copyChoice(id).then(
      (c) => alive && c && (setChoice(c), setMode((m) => m ?? c.mode)),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [id]);

  const picked = mode ?? choice?.mode ?? 'auto';
  const edited = Boolean(choice && picked !== choice.mode);
  // What the pick does here, said before it's saved.
  const preview = choice ? (edited ? pickCopy(picked, team ? 'beluga.json' : 'yours', choice.weight, { gitOutside: Boolean(choice.gitOutside) }) : choice) : undefined;
  const tag = (): ReactNode => {
    if (edited) return <SourceTag tone={team ? 'team' : 'mine'}>{team ? 'Will go in beluga.json' : 'Will be yours'}</SourceTag>;
    if (!choice) return null;
    const s = SOURCE[choice.source];
    return (
      <span title={s.detail}>
        <SourceTag tone={s.tone}>{s.label}</SourceTag>
      </span>
    );
  };
  const w = choice?.weight;
  // The numbers behind it, but what the sentence already says.
  const size = w ? `${formatBytes(w.trackedBytes)} in ${w.trackedFiles.toLocaleString('en-US')} files` : '';
  const facts = w ? [preview?.why.includes(size) ? '' : size, w.ignoredBytes ? `${formatBytes(w.ignoredBytes)} more that git ignores` : '', `${formatBytes(w.freeBytes)} free`].filter(Boolean).join(' · ') : undefined;
  const hint = preview ? (
    <>
      {preview.why}
      {facts ? (
        <>
          <br />
          <span data-copy-facts>{facts}</span>
        </>
      ) : null}
      {choice?.devDriveHelps && id ? (
        <>
          <br />
          {'A Dev Drive would make them instant. '}
          <button type="button" className={r.link} onClick={() => openSheet({ kind: 'dev_drive', projectId: id, fromSettings: true })}>
            What’s a Dev Drive?
          </button>
        </>
      ) : null}
    </>
  ) : (
    'Measuring this project…'
  );

  const fields = (
    <>
      <Field label="New worktrees" htmlFor="worktree-copy" hint={hint} aside={tag()}>
        <Popup<CopyMode> id="worktree-copy" value={picked} onChange={setMode} options={COPY_MODES.map((m) => ({ value: m, label: COPY_MODE_LABEL[m], description: m === 'turns' && choice?.gitOutside ? `${DETAIL[m]}. Needs git in the project folder.` : DETAIL[m], icon: ICON[m] }))} />
      </Field>
      {project?.plastic ? (
        <Field label="Git" htmlFor="git-place">
          <Popup<GitPlace> id="git-place" value={gitPlace} onChange={setGitPlace} options={GIT_PLACES} />
        </Field>
      ) : null}
    </>
  );
  return {
    fields,
    changed: edited || gitPlace !== gitNow,
    save: (toTeam) => {
      if (id && gitPlace !== gitNow) void api.projects.setGitPlace(id, gitPlace);
      if (!id || !choice) return;
      // Saving for the team moves a choice of yours into beluga.json too.
      if (edited || (toTeam && choice.source === 'yours')) void api.projects.setCopy(id, picked, toTeam);
    },
  };
}
