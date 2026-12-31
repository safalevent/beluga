import { useEffect, useState } from 'react';
import type { ArchivePreview } from '@beluga/workspaces/archive.js';
import { formatBytes } from '@beluga/shared/format.js';
import type { EnvChange } from '@beluga/workspaces/env.js';
import { type DeletePlan, inMainFolder, stuckInArchive } from '@beluga/workspaces/types.js';
import { archiveOptionId } from '@beluga/ui/menus.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { branchState } from '@beluga/core/branch-state.js';
import { COMPUTER_WORD } from '@beluga/shared/assistant.js';
import { Alert, Checkbox } from '../../components/Alert.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import type { NativeMenuProps } from './index.js';
import { count, usePick } from './pick.js';
import { DELETE_CHECK_MS, useFamilyNotice } from './FamilyNotice.js';
import { FamilyCloses, WhatCloses, useLeavePreview } from './WhatCloses.js';
import type { DockerChoice } from '@beluga/shared/docker-choice.js';
import { useDockerPicks } from './DockerCloses.js';
import s from './menus.module.css';

const NO_ENV: readonly EnvChange[] = [];
const NO_KEYS: readonly string[] = [];

/** The keys that differ in one env file, as small tags: +NEW, ~CHANGED, −REMOVED. */
export function EnvKeys({ change }: { change: EnvChange }) {
  if (change.binary) return <span className={s.muted}>the file differs</span>;
  return (
    <span className={s.keys}>
      {change.added.map((k) => (
        <span key={`+${k}`} className={s.keyAdded} title="Added in this worktree">
          +{k}
        </span>
      ))}
      {change.changed.map((k) => (
        <span key={`~${k}`} className={s.keyChanged} title="Changed in this worktree">
          ~{k}
        </span>
      ))}
      {change.removed.map((k) => (
        <span key={`-${k}`} className={s.keyRemoved} title="Removed in this worktree">
          −{k}
        </span>
      ))}
    </span>
  );
}

/** What archiving a worktree would clear (asked once the dialog opens; undefined until then). */
function useArchivePlan(id: string, worktree: boolean): ArchivePreview | undefined {
  const api = useApi();
  const [plan, setPlan] = useState<ArchivePreview | undefined>();
  useEffect(() => {
    if (!worktree) return;
    let live = true;
    api.workspaces.archivePlan(id).then(
      (p) => live && setPlan(p ?? undefined),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id, worktree]);
  return plan;
}

/**
 * What deleting a worktree would lose that archiving keeps: `null` once asked and there's nothing,
 * undefined while asking, `'late'` when Beluga could not tell, or said nothing within DELETE_CHECK_MS
 * (an answer after that still replaces it).
 */
function useDeletePlan(id: string, worktree: boolean): DeletePlan | null | undefined | 'late' {
  const api = useApi();
  const [plan, setPlan] = useState<DeletePlan | null | undefined | 'late'>(worktree ? undefined : null);
  useEffect(() => {
    if (!worktree) return;
    let live = true;
    const timer = setTimeout(() => live && setPlan((p) => (p === undefined ? 'late' : p)), DELETE_CHECK_MS);
    api.workspaces.deletePlan(id).then(
      (p) => live && setPlan(p ?? null),
      () => live && setPlan('late'),
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, worktree]);
  return plan;
}

/**
 * Archive or delete a workspace: what happens, in a sentence; archiving keeps everything of
 * yours (uncommitted work too) and says how much space it frees; env changes the main folder
 * doesn't have are listed and copied back if you like.
 */
export function ConfirmAlert({ menu, close }: NativeMenuProps<'confirm'>) {
  const api = useApi();
  const { client } = useBeluga();
  const dockerPicks = useDockerPicks();
  const family = useFamilyNotice(menu.id, menu.action);
  const pick = usePick(menu);
  const pickDelete = usePick({ kind: 'confirm', action: 'delete', id: menu.id, told: family.told });
  // Archive Instead picks from the archive menu: the delete menu has no archive options, so picking there did nothing.
  const pickArchive = usePick({ kind: 'confirm', action: 'archive', id: menu.id });
  const ws = useApp((st) => findWorkspace(st.projects, menu.id));
  const env = useApp((st) => st.envChanges[menu.id] ?? NO_ENV);
  // Variables set for this worktree alone (BLG-924): carried to the project unless you untick it (a chat in Chats has none to carry to).
  const ownVars = useApp((st) => (st.projects.find((p) => p.id === ws?.projectId)?.root ? st.envKeys.worktrees?.[menu.id] : undefined) ?? NO_KEYS);
  // The same for each worktree that goes with it: what a dialog of its own would ask.
  const others = useApp(
    (st) =>
      family.worktrees.flatMap(({ id, name }) => {
        const project = st.projects.find((p) => p.workspaces.some((w) => w.id === id));
        const changes = st.envChanges[id] ?? NO_ENV;
        const vars = (project?.root ? st.envKeys.worktrees?.[id] : undefined) ?? NO_KEYS;
        return changes.length || vars.length ? [{ id, name, project: project?.name ?? 'the project', env: changes, vars }] : [];
      }),
    sameDeep,
  );
  const projectName = useApp((st) => st.projects.find((p) => p.id === ws?.projectId)?.name ?? 'the project');
  const [copyEnv, setCopyEnv] = useState(true);
  const [saveEnv, setSaveEnv] = useState(false);
  const [carry, setCarry] = useState(true);
  const [removeToo, setRemoveToo] = useState(false);
  const plan = useArchivePlan(menu.id, menu.action !== 'delete' && ws?.kind === 'worktree' && !ws.archived);
  // Merged into main here and not pushed (BLG-1390): deleting is fine, but the confirm says it isn't shipped.
  const notOnRemote = useApp((st) => {
    const w = menu.action === 'delete' ? findWorkspace(st.projects, menu.id) : undefined;
    return w ? branchState(st, w)?.notOnRemote : undefined;
  });
  const lose = useDeletePlan(menu.id, menu.action === 'delete' && ws?.kind === 'worktree' && !ws.external);
  // What it has running (servers, processes, terminals): all of it stops (BLG-1173). Its containers: as picked (BLG-1839).
  const open = useLeavePreview(menu.id, ws !== undefined && ws.kind !== 'main');
  // Delete pressed before the commit check answered: it goes as soon as the check finds nothing to lose.
  const [deleteAsked, setDeleteAsked] = useState(false);
  const removed = [...new Set([...env, ...others.flatMap((o) => o.env)].flatMap((c) => c.removed))];
  // With others going too, all are copied together in `go`, its own first.
  const withEnv = copyEnv && env.length > 0 && !others.length;
  const all = withEnv && removeToo && env.some((c) => c.removed.length) ? '-all' : '';
  /** Carry its variables and save in Beluga first (it reads the worktree's files, so before they go), then the option. */
  const go = (option: string, from = pick, before?: () => Promise<void>): void => {
    // Read now: the picks go with the dialog.
    const leaving = option.startsWith('confirm-delete') ? 'delete' : 'archive';
    const docker = [...dockerPicks.current].map(([id, choice]) => [id, choice(leaving)] as const);
    // Asked before anything is done, so a Cancel there leaves all as it was.
    family.ask(close, (answer) => void (before?.() ?? Promise.resolve()).then(() => leave(option, from, docker, answer)));
  };
  const leave = (option: string, from: typeof pick, docker: ReadonlyArray<readonly [string, DockerChoice]>, answer: () => void): void => {
    const leaving = option.startsWith('confirm-delete') ? 'delete' : 'archive';
    const first = [...(carry && ownVars.length ? [api.env.carryWorktree(menu.id)] : []), ...(saveEnv && env.length ? [api.workspaces.saveEnvInBeluga(menu.id)] : [])];
    void Promise.allSettled(first)
      .then(async () => {
        // One after the other: two of them can write the same main folder's .env.
        if (others.length && copyEnv && env.length) await api.workspaces.applyEnvBack(menu.id, removeToo, true).catch(() => undefined);
        for (const o of others) {
          if (carry && o.vars.length) await api.env.carryWorktree(o.id).catch(() => undefined);
          if (saveEnv && o.env.length) await api.workspaces.saveEnvInBeluga(o.id).catch(() => undefined);
          if (copyEnv && o.env.length) await api.workspaces.applyEnvBack(o.id, removeToo, true).catch(() => undefined);
        }
      })
      // One that could not be saved stops it: a container picked to stay must not go.
      .then(() => Promise.all(docker.map(([id, choice]) => api.workspaces.chooseDocker(id, choice))))
      .then(
        () => {
          answer();
          from(option);
        },
        (err: unknown) => toast(client, `Nothing was ${leaving === 'delete' ? 'deleted' : 'archived'}: Beluga couldn’t save what to do with its containers. ${err instanceof Error ? err.message : String(err)}`, 'error'),
      );
  };
  const remove = (): void => go(withEnv ? `confirm-delete-env${all}` : 'confirm-delete', pickDelete);
  useEffect(() => {
    // Nothing would be lost: delete now. Work would be lost, or Beluga could not tell: the dialog says so, and you choose again.
    if (!deleteAsked || lose === undefined || !family.checked) return;
    if (lose === null && !family.loses) remove();
    else setDeleteAsked(false);
  }, [deleteAsked, lose, family.checked, family.loses]);
  if (!ws) return null;
  // A worktree's lists what closes with it: wide, so its rows and commands read on one line.
  const wide = ws.kind === 'worktree' || Boolean(open?.containers.length) || family.worktrees.length > 0;
  const action = menu.action === 'delete' ? 'delete' : 'archive';
  const closes =
    open || family.worktrees.length ? (
      <>
        <WhatCloses id={ws.id} open={open} action={action} picks={dockerPicks} />
        {family.worktrees.map((w) => (
          <FamilyCloses key={w.id} id={w.id} name={w.name} action={action} picks={dockerPicks} />
        ))}
      </>
    ) : null;
  // A task in the main folder itself leaves its files there: Delete loses none of them.
  const changed = inMainFolder(ws) ? 0 : (ws.status?.changed ?? 0);
  const envs = [...(env.length ? [{ id: ws.id, name: ws.name, env }] : []), ...others.filter((o) => o.env.length)];
  const vars = [...ownVars, ...others.flatMap((o) => o.vars)];
  // Only its own: "its". Else whose they are is said.
  const its = others.length ? 'their' : 'its';
  const homes = [...new Set([...(ownVars.length ? [projectName] : []), ...others.flatMap((o) => (o.vars.length ? [o.project] : []))])];
  const home = homes.length > 1 ? 'their projects' : (homes[0] ?? projectName);
  const table = envs.length
    ? {
        caption: 'Env changes made here, not in the main folder yet',
        columns: [...(others.length ? ['Worktree'] : []), 'File', 'Keys'],
        rows: envs.flatMap((o) => o.env.map((c) => [...(others.length ? [o.name] : []), <code key="f">{c.file}</code>, <EnvKeys key="k" change={c} />])),
      }
    : undefined;
  // Where its env changes go before it does: the main folder's file, Beluga, both, or nowhere (BLG-369),
  // and its own variables to the project's (BLG-924), so nothing it worked out is lost.
  const envBox =
    envs.length || vars.length ? (
      <>
        {vars.length ? <Checkbox checked={carry} onChange={setCarry} label={`Carry ${its} ${vars.length === 1 ? 'variable' : `${vars.length} variables`} to ${home}`} detail={`${vars.slice(0, 4).join(', ')}${vars.length > 4 ? '…' : ''}: set for ${others.length ? 'these worktrees' : 'this worktree'} only. ${homes.length > 1 ? 'Each project’s' : `${home}’s`} own get them (same name: ${others.length ? 'the' : 'this'} worktree’s wins)`} /> : null}
        {envs.length ? <Checkbox checked={copyEnv} onChange={setCopyEnv} label={`Copy ${its} .env changes into the main folder’s .env`} detail="Added and changed keys: every new worktree starts with them" /> : null}
        {copyEnv && removed.length ? <Checkbox checked={removeToo} onChange={setRemoveToo} label={`Also remove ${removed.slice(0, 3).join(', ')}${removed.length > 3 ? '…' : ''} there`} detail={`Taken out in ${others.length ? 'these worktrees' : 'this worktree'}. Off: the main folder keeps them`} /> : null}
        {envs.length ? <Checkbox checked={saveEnv} onChange={setSaveEnv} label={`Save ${its} .env changes in Beluga`} detail="The project’s own variables: every run gets them, and the file stays as it is" /> : null}
      </>
    ) : null;
  const boxes =
    closes || envBox || family.box ? (
      <>
        {family.box}
        {closes}
        {envBox}
      </>
    ) : null;
  const archiveOption = archiveOptionId(withEnv, Boolean(all));

  if (menu.action === 'delete') {
    const worktree = ws.kind === 'worktree' && !ws.external;
    // Delete never waits to be pressed: pressed while it's still known whether unpushed commits would go
    // with it (BLG-946), it deletes once that's known to be nothing, or shows the warning.
    const asking = lose === undefined || !family.checked;
    const waiting = asking && deleteAsked;
    // No answer in time: Delete is yours to choose, with Archive (which keeps everything) beside it.
    const late = lose === 'late';
    const archiveInstead = (): void => go(archiveOption, pickArchive);
    // Commits pushed nowhere (BLG-617): say how many, and Archive (which keeps them) is the main button.
    if (lose && lose !== 'late') {
      const it = lose.unpushed === 1 ? 'it' : 'them';
      return (
        <Alert
          icon="alert"
          tone="danger"
          title={lose.plastic ? `Delete “${ws.name}” and its unmerged work?` : lose.unchecked ? `Delete “${ws.name}”? Beluga could not check its commits` : `Delete “${ws.name}” and its unpushed work?`}
          message={
            <>
              {lose.plastic ? (
                // Plastic keeps a branch with changesets: what goes is the task that would merge them (B2-85).
                <p>
                  <strong>{count(lose.unpushed, 'changeset')}</strong> on <code>{lose.branch}</code> {lose.unpushed === 1 ? 'isn’t' : 'aren’t'} merged into <code>{lose.into}</code>. {lose.unpushed === 1 ? 'It stays' : 'They stay'} on the branch in Plastic. Deleting loses the task, its folder and the conversation, and you can’t undo it.
                </p>
              ) : lose.unchecked ? (
                // The remote couldn't be reached (BLG-1315): they may be pushed or merged already, so it doesn't say "never pushed".
                <p>
                  Beluga could not reach the remote to check whether <strong>{count(lose.unpushed, 'commit')}</strong> on <code>{lose.branch}</code> {lose.unpushed === 1 ? 'is' : 'are'} pushed or merged into <code>{lose.into}</code>. If not, deleting loses {it}, with the folder and the conversation, and you can’t undo it.
                </p>
              ) : (
                <p>
                  <strong>{count(lose.unpushed, 'commit')}</strong> on <code>{lose.branch}</code> {lose.unpushed === 1 ? 'was' : 'were'} never pushed or merged into <code>{lose.into}</code>. Deleting loses {it}, with the folder and the conversation, and you can’t undo it.
                </p>
              )}
              {lose.subjects.length ? (
                <ul className={s.subjects}>
                  {lose.subjects.map((subject, i) => (
                    <li key={i}>{subject}</li>
                  ))}
                </ul>
              ) : null}
              <p>{ws.archived ? `It’s archived: the ${lose.plastic ? 'task' : 'branch'} and the conversation are kept as long as it stays that way.` : `Archive keeps the ${lose.plastic ? 'task' : 'branch'} and the conversation, and still frees the space.`}</p>
            </>
          }
          table={table}
          confirm={ws.archived ? { label: 'Keep It', onClick: close } : { label: 'Archive Instead', onClick: archiveInstead }}
          alternative={{ label: 'Delete Anyway', destructive: true, onClick: remove }}
          onCancel={close}
          wide={wide}
        >
          {boxes}
        </Alert>
      );
    }
    // Uncommitted changes go with the folder, and work only in main here isn't shipped (BLG-1428): Archive leads, as for unpushed commits.
    const careful = family.loses || (worktree && changed > 0) || Boolean(notOnRemote);
    const title = family.loses ? `Delete “${ws.name}” and its ${family.word}’ unpushed work?` : worktree && changed > 0 ? `Delete “${ws.name}” and its ${ws.plasticTask ? 'pending' : 'uncommitted'} changes?` : notOnRemote ? `Delete “${ws.name}”? ${notOnRemote} doesn’t have its work yet` : `Delete “${ws.name}”?`;
    return (
      <Alert
        icon="alert"
        tone="danger"
        title={title}
        message={
          <>
            <p>
              {worktree && ws.plasticTask && inMainFolder(ws) ? (
                <>This deletes the conversation. The task’s files in your main folder stay as they are.</>
              ) : worktree && ws.plasticTask ? (
                <>
                  This deletes the task’s folder and the conversation. {ws.plasticTask.pendingMode ? 'What it put in the main folder stays there.' : <>What is checked in on <code>{ws.branch || ws.base}</code> stays on Plastic.</>}
                  {changed ? <> <strong>{count(changed, 'pending file')}</strong> not checked in (see Changes) {changed === 1 ? 'goes' : 'go'} with the folder.</> : null}
                </>
              ) : worktree ? (
                <>
                  This deletes the worktree folder, its branch <code>{ws.branch ?? ''}</code> and the conversation.
                </>
              ) : (
                'This removes it from Beluga and deletes the conversation.'
              )}
            </p>
            {worktree && ws.status?.carried ? (
              <p>
                <strong>{count(ws.status.carried, 'file')}</strong> that came along when it started {ws.status.carried === 1 ? 'is' : 'are'} still local here and {ws.status.carried === 1 ? 'goes' : 'go'} with the folder.
              </p>
            ) : null}
            <p>You can’t undo this.</p>
            {/* A Plastic task's pending files are named above already. */}
            {worktree && changed > 0 && !ws.plasticTask ? (
              <p>
                <strong>{count(changed, 'uncommitted file')}</strong> {changed === 1 ? 'is' : 'are'} in no commit: deleting loses {changed === 1 ? 'it' : 'them'}.
              </p>
            ) : null}
            {notOnRemote ? (
              <p>
                Its work is only in the main folder on this {COMPUTER_WORD}: <code>{notOnRemote}</code> doesn’t have it yet. Push first to ship it.
              </p>
            ) : null}
            {waiting ? <p className={s.muted}>Checking for work that would be lost, then deleting…</p> : null}
            {late ? <p className={s.muted}>{ws.plasticTask ? 'Beluga couldn’t ask the Plastic server which changesets aren’t merged yet (they stay on the branch either way).' : 'Beluga couldn’t finish checking for commits that were never pushed.'} {ws.archived ? 'Keep it archived if you’re not sure.' : `If you’re not sure, Archive keeps the ${ws.plasticTask ? 'task' : 'branch'} and the conversation.`}</p> : null}
          </>
        }
        table={table}
        // A thread's work would go: as with its own unpushed commits, the way that keeps it is the main button.
        {...(careful
          ? { confirm: ws.archived ? { label: 'Keep It', onClick: close } : { label: 'Archive Instead', onClick: archiveInstead }, alternative: { label: 'Delete Anyway', destructive: true, onClick: remove } }
          : { confirm: { label: waiting ? 'Deleting…' : 'Delete', destructive: true, disabled: waiting, onClick: asking ? () => setDeleteAsked(true) : remove }, ...(late && !ws.archived ? { alternative: { label: 'Archive Instead', onClick: archiveInstead } } : {}) })}
        onCancel={close}
        wide={wide}
      >
        {boxes}
      </Alert>
    );
  }

  const worktree = ws.kind === 'worktree';
  // Straight to its branch with no branch of its own, with pending work (B22-12): Archive can't keep it, so it isn't offered.
  const stuck = stuckInArchive(ws);
  const freed = plan?.dropBytes ? ` (${formatBytes(plan.dropBytes)} here)` : '';
  const message = (
    <>
      <p>
        {worktree && inMainFolder(ws) ? (
          'The conversation leaves the sidebar. The task’s files in your main folder stay as they are.'
        ) : worktree ? (
          <>
            {ws.plasticTask?.pendingMode ? (
              <>What it put in the main folder stays there as pending changes.</>
            ) : ws.plasticTask && !ws.branch && changed ? (
              // Straight to its branch with no branch of its own (B22-12): nothing goes on the branch unasked, so pending work stops Archive.
              <><strong>{count(changed, 'pending file')}</strong> {changed === 1 ? 'isn’t' : 'aren’t'} on <code>{ws.base ?? ''}</code> yet, and it has no branch of its own to keep {changed === 1 ? 'it' : 'them'}: Archive stops until {changed === 1 ? 'it lands' : 'they land'} (Land on {ws.base ?? ''} Now) or you undo {changed === 1 ? 'it' : 'them'}.</>
            ) : ws.plasticTask ? (
              <>Everything of yours is kept: {changed ? <><strong>{count(changed, 'pending file')}</strong> {changed === 1 ? 'is' : 'are'} checked in on its branch first</> : 'what is checked in stays on Plastic'}, and files Plastic doesn’t track, like a private <code>.env</code>, are kept here.</>
            ) : (
              <>Everything of yours is kept: {changed ? <strong>{count(changed, 'uncommitted file')}</strong> : 'uncommitted changes'}, new files, and ignored files like <code>.env</code>.</>
            )}{stuck ? null : <> Its dependencies, builds and caches are cleared to save space{freed}, and the folder goes.</>}
          </>
        ) : (
          'The chat leaves the sidebar. You can restore it from Overview.'
        )}
      </p>
      {plan?.pending ? (
        <ul className={s.subjects} data-archive-pending="">
          {plan.pending.files.map((f) => (
            <li key={f}>
              <code>{f}</code>
            </li>
          ))}
          {plan.pending.count > plan.pending.files.length ? <li>and {count(plan.pending.count - plan.pending.files.length, 'more file')}</li> : null}
        </ul>
      ) : null}
      {plan?.unlanded ? (
        <>
          <p>
            <strong>{count(plan.unlanded.count, 'changeset')}</strong> on <code>{ws.branch ?? ''}</code> {plan.unlanded.count === 1 ? 'isn’t' : 'aren’t'} merged into <code>{plan.unlanded.into}</code> yet. {plan.unlanded.count === 1 ? 'It stays' : 'They stay'} on the branch: restore the task to merge {plan.unlanded.count === 1 ? 'it' : 'them'}.
          </p>
          <ul className={s.subjects} data-archive-unlanded="">
            {plan.unlanded.comments.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
            {plan.unlanded.count > plan.unlanded.comments.length ? <li>and {count(plan.unlanded.count - plan.unlanded.comments.length, 'more changeset')}</li> : null}
          </ul>
        </>
      ) : null}
      {worktree ? (
        <p>
          {inMainFolder(ws) ? (
            <>The conversation stays, and Restore brings it back.</>
          ) : ws.plasticTask?.pendingMode ? (
            <>The conversation stays. Restoring makes its folder again on <code>{ws.base ?? ''}</code>, with what is pending in the main folder.</>
          ) : ws.plasticTask && !ws.branch ? (
            <>The conversation stays. Restoring makes its folder again on <code>{ws.base ?? ''}</code>.</>
          ) : plan?.branchGoes ? (
            <>Its branch <code>{ws.branch ?? ''}</code> has nothing on it, so it’s removed too; the conversation stays. Restoring makes the branch again where it started.</>
          ) : (
            <>Its branch <code>{ws.branch ?? ''}</code> and the conversation stay. Restoring brings the folder back as it was{plan?.remake.length ? <> and runs the project’s setup to make the rest again</> : null}.</>
          )}
        </p>
      ) : null}
    </>
  );
  // With env changes, "copy them first" goes before whichever way you archive.
  const archive = (): void => go(archiveOption);
  const commitOwn = Boolean(changed) && !ws.plasticTask;
  // Its own only when it has some: a chat's folder can be the project's main folder.
  const commitAndArchive = (): void =>
    go(commitOwn ? 'confirm-commit-archive' : archiveOption, pick, async () => {
      close();
      // The worktrees that go with it first. One that can't commit is archived with its changes kept, as on its own.
      for (const id of family.commits) await api.workspaces.commit(id).catch(() => undefined);
      if (commitOwn && withEnv) await api.workspaces.applyEnvBack(menu.id, Boolean(all));
    });
  return (
    <Alert
      icon="archive"
      tone="info"
      title={`Archive “${ws.name}”?`}
      message={message}
      table={table}
      confirm={{ label: 'Archive', onClick: archive, ...(stuck ? { disabled: true } : {}) }}
      {...(commitOwn || family.commits.length ? { alternative: { label: 'Commit & Archive', onClick: commitAndArchive } } : {})}
      onCancel={close}
      wide={wide}
    >
      {boxes}
    </Alert>
  );
}
