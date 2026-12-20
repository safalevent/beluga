import { existsSync } from 'node:fs';
import path from 'node:path';
import type { CmRunner } from './plastic.js';
import { ART_TYPES } from './plastic-tasks.js';

/**
 * Plastic locks before a task's agent writes a file (B22-94, owner: "Respect and take"). cm 11 (lab fit E7):
 * `cm lock list --anystatus` lists each lock's holder branch, status and user; `cm checkout <file>` takes the
 * lock when the server's lock rules cover the file; a check-in of a file locked from another branch fails.
 * cm has no command that lists the rules (they live on the server), so the checkout runs only for the types
 * lock rules cover in a game repository (scenes, prefabs, assets, art, binaries).
 */

/** Types lock rules usually cover: Unity's scenes, prefabs and assets, and art and binaries. */
export const LOCKABLE: ReadonlySet<string> = new Set([...ART_TYPES.map((t) => t.slice(1)), '.unity', '.prefab', '.asset', '.mat', '.anim', '.controller', '.physicmaterial', '.cubemap', '.lighting', '.bin', '.uasset', '.umap']);

export interface PlasticLock {
  /** Server path ("/Assets/Main.unity"). */
  readonly path: string;
  /** The branch that holds it. */
  readonly branch: string;
  readonly status: string;
  readonly owner: string;
}

/** `cm lock list --anystatus --machinereadable --smartlocks --fieldseparator=|`: rep|itemid|guid|date|dest|rev|holder branch|rev|status|user|workspace|path. */
export function parseLocks(out: string): PlasticLock[] {
  const locks: PlasticLock[] = [];
  for (const line of out.split(/\r?\n/)) {
    const f = line.split('|');
    if (f.length < 12 || !/^\d+$/.test(f[1]!.trim())) continue;
    locks.push({ path: f.slice(11).join('|').trim(), branch: f[6]!.trim(), status: f[8]!.trim(), owner: f[9]!.trim() });
  }
  return locks;
}

export const LOCK_LIST = ['lock', 'list', '--anystatus', '--machinereadable', '--smartlocks', '--fieldseparator=|'];

/**
 * One run's gate (`dir`: the task's folder, on `branch`): → for a file about to be written, why not (someone else
 * holds its lock), or undefined after taking its lock (`cm checkout`) when it is a lockable type Plastic has.
 * One `cm lock list` per run, read when the first file in the folder is written; one checkout per file.
 */
export function lockGate(cm: CmRunner, o: { readonly dir: string; readonly branch: string }): (file: string) => Promise<string | undefined> {
  let locks: Promise<PlasticLock[]> | undefined;
  const taken = new Set<string>();
  return async (file) => {
    const rel = path.relative(o.dir, path.resolve(o.dir, file));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
    const server = `/${rel.split(path.sep).join('/')}`;
    // A lock list that can't be read (offline) leaves the edit as before: the check-in still meets the lock.
    locks ??= cm(o.dir, LOCK_LIST).then(parseLocks, () => []);
    const held = (await locks).find((l) => l.path.toLowerCase() === server.toLowerCase() && l.branch !== o.branch);
    if (held) return `${rel.split(path.sep).join('/')} is locked in Plastic by ${held.owner || 'a teammate'} on ${held.branch}${held.status && held.status !== 'Locked' ? ` (${held.status.toLowerCase()} until it is merged)` : ''}: this task can’t check in a change to it. Leave it, or ask them to check it in or unlock it, then try again.`;
    if (!LOCKABLE.has(path.extname(rel).toLowerCase()) || taken.has(server.toLowerCase()) || !existsSync(path.join(o.dir, rel))) return undefined;
    taken.add(server.toLowerCase());
    // A private file has nothing to check out; a lock taken meanwhile by someone else is what cm says.
    return cm(o.dir, ['checkout', path.join(o.dir, rel)]).then(
      () => undefined,
      (err: unknown) => {
        const said = err instanceof Error ? err.message : String(err);
        if (/lock/i.test(said)) taken.delete(server.toLowerCase());
        return /lock/i.test(said) ? `Plastic didn’t let this task take the lock on ${rel.split(path.sep).join('/')}: ${said.trim().split('\n').at(-1)}` : undefined;
      },
    );
  };
}

/** The file a write tool is about to write, from its input. */
export const writtenFile = (toolName: string, input: Record<string, unknown>): string | undefined => {
  const field = toolName === 'NotebookEdit' ? 'notebook_path' : toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit' ? 'file_path' : undefined;
  const value = field ? input[field] : undefined;
  return typeof value === 'string' ? value : undefined;
};

/** A run's `beforeTool` for a Plastic task: each write tool's file goes through lockGate. */
export function writeLockGate(cm: CmRunner, dir: string, branch: string): (toolName: string, input: Record<string, unknown>) => Promise<string | undefined> {
  const gate = lockGate(cm, { dir, branch });
  return async (toolName, input) => {
    const file = writtenFile(toolName, input);
    return file ? gate(file) : undefined;
  };
}
