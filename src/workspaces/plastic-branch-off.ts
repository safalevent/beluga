import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fingerprint } from './carried.js';
import { type CmRunner, parseStatusHeader } from './plastic.js';
import { putBack, rawStatus } from './plastic-shelve.js';
import { MERGE_MS, inside, layPending, pendingFiles, remakeBranch, writeSeen } from './plastic-tasks.js';

/**
 * Work on a Branch for a Straight to its branch task (B22-102): its folder goes onto a new branch
 * (`want`, "-2" when taken) made at the very changeset it is on, so the switch changes no file. cm
 * brings the pending changes along (`switch --noinput`: its own shelve, made, applied and deleted);
 * what that checked out goes back to plain pending. Each pending file is copied aside first and laid
 * back if the switch left it different, and a switch that fails deletes the empty branch. → the branch.
 */
export async function switchToNewBranch(cm: CmRunner, dir: string, want: string, title: string): Promise<string> {
  const head = parseStatusHeader(await cm(dir, ['status', '--header']));
  if (head.changeset === undefined) throw new Error('Couldn’t read the changeset its folder is on from cm status');
  const files = await pendingFiles(cm, dir);
  const hashes = Object.fromEntries(files.map((f) => [f.path, fingerprint(dir, f.path)]));
  const pack = mkdtempSync(path.join(os.tmpdir(), 'beluga-branch-off-'));
  try {
    layPending(files, dir, pack);
    const branch = await remakeBranch(cm, { root: dir, branch: want, title, cs: head.changeset });
    const codes = await rawStatus(cm, dir);
    try {
      await cm(dir, ['switch', `br:${branch}`, '--noinput'], undefined, { timeoutMs: MERGE_MS });
      await putBack(cm, dir, codes);
    } catch (err) {
      // Still on its old branch: the new one has nothing on it.
      const on = await cm(dir, ['status', '--header']).then((out) => parseStatusHeader(out).branch, () => undefined);
      if (on !== undefined && on !== branch) await cm(dir, ['branch', 'delete', `br:${branch}`]).catch(() => undefined);
      throw err;
    } finally {
      for (const [rel, was] of Object.entries(hashes)) {
        const at = inside(dir, rel);
        if (!at || fingerprint(dir, rel) === was) continue;
        if (!was) rmSync(at, { recursive: true, force: true });
        else if (existsSync(path.join(pack, rel))) (mkdirSync(path.dirname(at), { recursive: true }), writeSeen(at, readFileSync(path.join(pack, rel))));
      }
    }
    return branch;
  } finally {
    rmSync(pack, { recursive: true, force: true });
  }
}
