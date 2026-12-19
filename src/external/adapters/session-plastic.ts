import { existsSync } from 'node:fs';
import type { Session } from '../../core/session.js';
import { splitCarried } from '../../workspaces/carried.js';
import type { CommitInfo } from '../../workspaces/history.js';
import { plasticCommit, plasticLog } from '../../workspaces/history-plastic.js';
import { mainSnapshot, ownChanges, pendingState, stillTasks } from '../../workspaces/plastic-pending.js';
import { changesetBranch, checkinMainPaths, headOf, pendingFiles, pendingWork, taskStatus, type PendingFile } from '../../workspaces/plastic-tasks.js';
import { type Project, type Workspace, inMainFolder } from '../../workspaces/types.js';
import { ToolRefusal } from '../domain/decide.js';
import type { PendingPath, PlasticPort } from '../ports/plastic.js';

/** The most files one answer lists: the count says how many there are. */
const FILES_MAX = 500;

/** "cs:12" or "12" → 12. */
const numberOf = (hash: string): number => Number(hash.replace(/^cs:/, ''));
/** Plastic calls a file it doesn't have yet private. */
const pathOf = (f: PendingFile): PendingPath => ({ path: f.path, state: f.state === 'untracked' ? 'private' : f.state, ...(f.from ? { from: f.from } : {}) });
const pendingOf = (files: readonly PendingFile[]): { readonly pending: readonly PendingPath[]; readonly pendingCount: number } => ({ pending: files.slice(0, FILES_MAX).map(pathOf), pendingCount: files.length });
const changesetOf = (c: CommitInfo): Record<string, unknown> => ({
  changeset: numberOf(c.hash),
  owner: c.author.name,
  ...(c.date ? { date: new Date(c.date).toISOString() } : {}),
  comment: c.body ? `${c.subject}\n\n${c.body}` : c.subject,
  ...(c.parents[0] ? { parent: numberOf(c.parents[0]) } : {}),
  // Only a branch's newest changeset on the page says its branch.
  ...(c.refs[0] ? { newestOn: c.refs[0].name } : {}),
});

/** The Plastic port over a daemon's session: the workspace manager's own Plastic paths, with cm and never git. */
export function sessionPlastic(session: Session): PlasticPort {
  const ctl = () => {
    if (!session.workspaces) throw new Error('Worktrees need the Beluga app (its daemon).');
    return session.workspaces;
  };
  const projectWith = (id: string): Project | undefined => session.store.getState().projects.find((p) => p.root && p.plastic?.native && (p.id === id || p.workspaces.some((w) => w.id === id)));
  const need = (id: string): Project => projectWith(id) ?? refuse('That is not in a Plastic project.');
  type Task = Workspace & { readonly plasticTask: NonNullable<Workspace['plasticTask']> };
  /** A task with its folder there: an archived one has only its branch. One in pending changes mode has no branch. */
  const task = (id: string): Task => {
    const ws = need(id).workspaces.find((w) => w.id === id);
    if (!ws?.plasticTask || !(ws.branch || ws.plasticTask.pendingMode || ws.landOnBase)) return refuse('That is not a Plastic task: give a task’s id, from list_work.');
    if (ws.archived || !existsSync(ws.path)) return refuse(`${ws.name} is archived, so it has no folder: restore_worktree brings it back on ${ws.branch ?? ws.base}.`);
    return ws as Task;
  };
  /** A task with a branch of its own: what merges. The tools say it first (PENDING_MODE in tools/plastic.ts); this is the same no for any other caller. */
  const branched = (id: string): Task & { readonly branch: string } => {
    const ws = task(id);
    if (!ws.branch && ws.landOnBase) return refuse(`${ws.name} has no branch of its own: its workspace is on ${ws.base ?? need(id).base}, and Beluga checks its work in there when each turn ends, so there is nothing to merge. plastic_status shows what is pending in it.`);
    if (!ws.branch) return refuse(`${ws.name} keeps its work as pending changes in the main folder and has no branch. Use plastic_status to see that work, and plastic_checkin with the task and no paths to check it in.`);
    return ws as Task & { readonly branch: string };
  };
  const pendingTask = (id: string): ReturnType<PlasticPort['pendingTask']> => {
    const ws = projectWith(id)?.workspaces.find((w) => w.id === id);
    const mode = ws?.kind === 'worktree' && !ws.archived ? ws.plasticTask?.pendingMode : undefined;
    // One in the main folder itself (B22-41): its files still pending there, as its numbers were last read.
    return mode && { onBranch: ws!.base ?? '', ...(inMainFolder(ws!) ? { paths: [...ctl().manager.pendingPathsOf(id)], mainFolder: true as const } : { paths: Object.keys(mode.laid).sort() }) };
  };

  return {
    projectOf: (id) => {
      const project = projectWith(id);
      return project && { id: project.id, name: project.name };
    },
    pendingTask,
    status: async (where) => {
      const project = need(where);
      const cm = ctl().manager.cm;
      if (project.id === where) {
        const [head, pending] = await Promise.all([headOf(cm, project.root), pendingFiles(cm, project.root)]);
        // Pinned to a changeset (no branch): which branch that changeset is on, so the agent knows where to switch.
        const pinned = !head.branch && head.changeset !== undefined ? await changesetBranch(cm, project.root, head.changeset).catch(() => undefined) : undefined;
        const where = head.branch ? { branch: head.branch, ...(head.changeset !== undefined ? { changeset: head.changeset } : {}), behind: head.atHead === false } : { onChangeset: true, ...(head.changeset !== undefined ? { changeset: head.changeset } : {}), ...(pinned ? { changesetOnBranch: pinned } : {}), note: 'The main folder is on a changeset, not on a branch: tasks and merges go on, and plastic_update_main is refused until it is switched to a branch in Plastic.' };
        // As a new task picks it: the branch set in Project Settings, else the main folder's (or its changeset's).
        const startsFrom = await ctl().manager.workedOn(project, Promise.resolve(head)).catch(() => project.base);
        return { project: project.name, mainFolder: where, tasksStartFrom: startsFrom, ...pendingOf(pending) };
      }
      const ws = task(where);
      const into = ws.base ?? project.base;
      const mode = ws.plasticTask.pendingMode;
      if (mode && inMainFolder(ws)) {
        // It works in the main folder itself (B22-41): its files there, the ones still with its content; the owner's are plastic_status on the project.
        const files = await pendingFiles(cm, project.root);
        const mine = stillTasks(mode.laid, await mainSnapshot(cm, project.root, Promise.resolve(files)));
        const own = files.filter((f) => mine.some((rel) => rel === f.path || rel === f.from || rel.startsWith(`${f.path}/`)));
        return { task: ws.id, name: ws.name, pendingChanges: true, inMainFolder: true, onBranch: into, checkedIn: !own.length && Object.keys(mode.laid).length > 0, ...pendingOf(own) };
      }
      if (mode) {
        const [state, inFolder, inMain] = await Promise.all([pendingState(cm, { root: project.root, dir: ws.path, laid: mode.laid, came: mode.came }), pendingFiles(cm, ws.path).then((files) => ownChanges(ws.path, files, mode.came)), pendingFiles(cm, project.root)]);
        // Only what Beluga put there for this task: the owner's own pending changes are plastic_status on the project.
        const mine = inMain.filter((f) => f.path in mode.laid);
        return {
          task: ws.id, name: ws.name, pendingChanges: true, onBranch: into, startedAtChangeset: ws.plasticTask.baseCs,
          checkedIn: state.checkedIn || Boolean(mode.checkedIn && !state.changed),
          inMainFolder: mine.slice(0, FILES_MAX).map(pathOf), inMainFolderCount: mine.length,
          // In the task's folder and not in the main folder yet: they go there when its turn ends.
          notInMainFolderYet: state.waiting,
          ...pendingOf(inFolder),
        };
      }
      // Straight to P (B2-171): no branch of its own, its workspace is on P.
      if (!ws.branch && ws.landOnBase) return { task: ws.id, name: ws.name, straightTo: into, startedAtChangeset: ws.plasticTask.baseCs, note: `This task has no branch of its own: its workspace is on ${into}, and Beluga checks its work in there when each turn ends.`, ...pendingOf(await pendingWork(cm, ws.path)) };
      if (!ws.branch) return refuse('That is not a Plastic task: give a task’s id, from list_work.');
      const [numbers, all] = await Promise.all([taskStatus(cm, { dir: ws.path, branch: ws.branch, base: into, baseCs: ws.plasticTask.baseCs }), pendingFiles(cm, ws.path)]);
      // What came along from the main folder at the start, still as it came, is not the task's work (B2-145): the app's Merge leaves it out too.
      const { left, own } = splitCarried(ws.path, ws.carried, all);
      return { task: ws.id, name: ws.name, branch: ws.branch, mergesInto: into, startedAtChangeset: ws.plasticTask.baseCs, changesetsAhead: numbers.ahead, changesetsBehind: numbers.behind, merged: Boolean(numbers.landed), ...pendingOf(own), ...(left.length ? { cameAlong: left.slice(0, FILES_MAX), cameAlongCount: left.length } : {}) };
    },
    changes: async (id, file) => {
      const ws = task(id);
      const manager = ctl().manager;
      // Straight to P: no branch to diff against; its work is what its folder has pending until Beluga checks it in.
      if (!ws.branch && ws.landOnBase) {
        // The same list as the app's Changes tab (taskReview with no branch: pendingWork), B22-54.
        const files = (await pendingWork(manager.cm, ws.path)).map(pathOf);
        return { straightTo: ws.base ?? need(id).base, changesets: [], files: files.slice(0, FILES_MAX), fileCount: files.length, note: `This task checks its work in on ${ws.base ?? need(id).base} when each turn ends: plastic_changesets on the project lists those changesets.${file === undefined ? '' : ' A file’s diff is not kept for it: read the file in its folder.'}` };
      }
      if (file !== undefined) {
        const diff = await manager.fileDiff(id, file);
        return diff ? { file, diff } : { file, diff, note: 'This task has no change in that file. plastic_changes without file lists the files it changed.' };
      }
      const review = await manager.review(id);
      return { ...(ws.branch ? { branch: ws.branch, mergesInto: review.base } : { pendingChanges: true, onBranch: review.base }), changesets: review.commits.map((c) => ({ changeset: numberOf(c.hash), comment: c.subject })), files: review.files.slice(0, FILES_MAX).map((f) => ({ ...f, state: f.state === 'untracked' ? 'private' : f.state })), fileCount: review.files.length };
    },
    changesets: async (where, options) => {
      need(where);
      const manager = ctl().manager;
      const page = await plasticLog(manager.cm, manager.plasticHistoryAt(where)!, { ...(options.branch ? { branch: options.branch } : {}), ...(options.owner ? { author: options.owner } : {}), ...(options.before ? { before: options.before } : {}), ...(options.limit ? { limit: options.limit } : {}) });
      return { changesets: page.commits.map(changesetOf), ...(page.next ? { next: page.next } : {}) };
    },
    changeset: async (where, changeset) => {
      need(where);
      const manager = ctl().manager;
      const detail = await plasticCommit(manager.cm, manager.plasticHistoryAt(where)!.dir, String(changeset));
      return { ...changesetOf(detail.commit), files: detail.files, ...(detail.truncated ? { truncated: true } : {}) };
    },
    mergePreview: async (id) => {
      branched(id);
      const p = await ctl().manager.mergePreview(id);
      return {
        from: p.from,
        into: p.into,
        // What is not checked in stays behind: plastic_checkin or plastic_land first.
        pending: p.uncommitted,
        changesets: p.commits.map((c) => ({ changeset: numberOf(c.hash), comment: c.subject, owner: c.author })),
        changesetCount: p.commitCount,
        files: p.files,
        insertions: p.insertions,
        deletions: p.deletions,
        newOnInto: p.newOnTarget,
        ...(p.conflicts ? { conflicts: p.conflicts } : {}),
        ...(p.plastic?.mainOn !== undefined ? { mainFolderOn: p.plastic.mainOn } : {}),
        ...(p.plastic?.workedOn ? { tasksStartFrom: p.plastic.workedOn } : {}),
        ...(!p.commitCount && !p.files && !p.uncommitted ? { note: `Nothing to merge: what the task checked in is on ${p.into} already.` } : {}),
      };
    },
    checkin: async (where, paths, comment) => {
      const project = need(where);
      const c = ctl();
      const words = (comment?.trim() || `Check in ${paths.join(', ')}`).slice(0, 2000);
      if (project.id === where) return c.mainSync.checkinMain(project.id, paths, words);
      const ws = task(where);
      const mode = ws.plasticTask.pendingMode;
      if (mode && inMainFolder(ws)) {
        const out = await c.manager.checkInPending(where, comment?.trim() || `Check in ${ws.name}`);
        await c.refresh();
        // Nothing changed (B22-81): the words say what to do.
        return out.stopped ? refuse(out.stopped.message) : out;
      }
      if (mode) {
        // What the person saw on the card is what goes in: checkInPending first puts in the main folder what isn't there yet.
        const { waiting } = await pendingState(c.manager.cm, { root: project.root, dir: ws.path, laid: mode.laid, came: mode.came });
        if (waiting) return refuse(`${waiting === 1 ? 'A file' : `${waiting} files`} of ${ws.name} ${waiting === 1 ? 'is' : 'are'} not in the main folder yet: they go there when its turn ends. See plastic_status, then call plastic_checkin again.`);
        const now = pendingTask(where)?.paths ?? [];
        if (now.length !== paths.length || now.some((p, i) => p !== paths[i])) return refuse(`The work of ${ws.name} in the main folder changed since this call began. Call plastic_checkin again.`);
        const out = await c.manager.checkInPending(where, comment?.trim() || `Check in ${ws.name}`);
        await c.refresh();
        return out;
      }
      const made = await checkinMainPaths(c.manager.cm, ws.path, paths, words).catch((err: unknown) => {
        throw new Error(`Couldn’t check in ${paths.join(', ')}: ${err instanceof Error ? err.message : String(err)}`.replace('inside the main folder', 'inside the task’s folder'));
      });
      // The task's numbers in the app, as Check reads them.
      await c.mainSync.fetch(project.id, { quiet: true });
      return made;
    },
    land: async (id) => {
      // A pending changes task with a folder of its own lands too: its work goes in the main folder (B2-148). One in the main folder itself has nothing to put there (B22-41).
      const ws = task(id);
      if (inMainFolder(ws)) return refuse(`${ws.name} works in the main folder itself: its work is pending there already. Use plastic_status to see it, and plastic_checkin with the task and no paths to check it in.`);
      const result = await ctl().land(id);
      if (!result) throw new Error(`Beluga could not land ${ws.name}. It stays as it was.`);
      if (result.ok && result.pending) return { landed: true, pending: true, files: result.landed, into: ws.base ?? need(id).base };
      if (result.ok) return { landed: true, changesets: result.landed, into: ws.base ?? need(id).base };
      return { landed: false, reason: result.reason, files: result.files, ...('solving' in result && result.solving ? { solving: true } : {}) };
    },
    updateMain: async (projectId) => {
      const project = need(projectId);
      const outcome = await ctl().mainSync.update(project.id, { quiet: true });
      // B22-62: what it merged on the way, and what is left to settle.
      if (outcome.kind === 'updated') return { updated: true, branch: outcome.branch, ...(outcome.merged?.length ? { merged: outcome.merged, message: outcome.message } : {}), ...(outcome.marked?.length ? { conflictMarkers: outcome.marked } : {}), ...(outcome.whole?.length ? { keptYours: outcome.whole } : {}) };
      // Not updated, and nothing wrong: said so, so it reads as no failure.
      if (outcome.kind === 'up_to_date') return { updated: false, upToDate: true, branch: outcome.branch, message: 'The main folder already has the newest changeset of its branch.' };
      return { updated: false, message: 'message' in outcome ? outcome.message : `The main folder could not update (${outcome.kind}).` };
    },
    taskAt: async (projectId, changeset, by, name) => {
      const project = need(projectId);
      const c = ctl();
      const ws = await c.manager.createWorktreeAt(project.id, name?.trim() || `from-cs${changeset}`, String(changeset));
      c.manager.setStartedBy(ws.id, by);
      await c.refresh();
      return { id: ws.id, ...(ws.branch ? { branch: ws.branch } : {}) };
    },
  };
}

function refuse(message: string): never {
  throw new ToolRefusal('invalid_request', message);
}
