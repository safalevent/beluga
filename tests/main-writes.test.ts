import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type MainWrites, planMainWrites } from '../src/agent/main-writes.js';
import { type PolicyContext, decideTool } from '../src/agent/policy.js';
import { isReadOnlyCommand } from '../src/agent/read-only.js';
import { MainWriters } from '../src/core/main-writers.js';
import type { Workspace } from '../src/workspaces/types.js';
import { waitFor } from './helpers.js';

/** B22-126: a chat in a main folder changes only what its owner approved, and nothing merges there meanwhile. */

let base = '';
let root = '';
let script = '';
let writes: MainWrites;
const sh = (...args: string[]): string => execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString().trimEnd();

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'beluga-main-writes-')));
  root = path.join(base, 'game');
  script = path.join(base, 'tools dir', 'cards.py').split(path.sep).join('/');
  for (const d of ['game/board', 'game/src', 'game/docs/gdd', 'tools dir', 'ids']) mkdirSync(path.join(base, d), { recursive: true });
  for (const f of ['tools dir/cards.py', 'game/board.json', 'game/src/a.ts', 'game/board/run.py']) writeFileSync(path.join(base, f), 'x\n');
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.email', 't@t');
  sh('config', 'user.name', 'Tess');
  sh('add', '.');
  sh('commit', '-qm', 'init');
  writes = planMainWrites(root, { paths: ['board', 'docs/gdd/', 'board.json', path.join(base, 'ids')], commands: [`python "${script}"`] });
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('what a chat with approved places may do in a main folder', () => {
  const ctx = (over: Partial<PolicyContext> = {}): PolicyContext => ({ cwd: root, roots: [root], autoEdit: false, askOnly: true, scope: 'full', mainWrites: writes, ...over });
  const edit = (file: string, over?: Partial<PolicyContext>) => decideTool('Write', { file_path: path.resolve(root, file) }, ctx(over));
  const bash = (command: string, over?: Partial<PolicyContext>, tool = 'Bash') => decideTool(tool, { command }, ctx(over));

  it('writes in those places only, wherever a path or a link leads', () => {
    for (const f of ['board/items/new.md', 'docs/gdd/a.md', 'board.json', path.join(base, 'ids', 'last.json')]) expect(edit(f), f).toBe('allow');
    for (const f of ['src/a.ts', 'board/../src/a.ts', 'board.json.bak', 'boards/a.md', '.git/hooks/pre-commit', path.join(base, 'elsewhere.txt')]) expect(edit(f), f).toBe('deny');
    // A folder link out of an approved place (a junction on Windows needs no rights).
    symlinkSync(path.join(root, 'src'), path.join(root, 'board', 'out'), 'junction');
    expect(edit('board/out/a.ts')).toBe('deny');
    rmSync(path.join(root, 'board', 'out'), { recursive: true });
    // Without the approval nothing changes, and a secret or a file that runs code is no plain file there either.
    expect(edit('board/a.md', { mainWrites: undefined })).toBe('deny');
    expect(edit('board/.env')).toBe('deny');
    expect(edit('board/package.json')).toBe('ask');
  });

  it('runs those commands only, and no trick puts another one behind them', () => {
    expect(bash(`python "${script}" new --title "a; b"`)).toBe('allow');
    expect(bash(`python '${script}' list 2>&1`)).toBe('allow');
    expect(bash(`python "${script}" list | tail -5`)).toBe('ask');
    for (const command of [
      `python "${script}"/../evil.py`,
      `python "${script}".bak`,
      `python -c "x" "${script}"`,
      `PYTHONPATH=. python "${script}"`,
      `python "${script}" && rm -rf src`,
      `python "${script}" $(rm -rf src)`,
      `python "${script}" > src/a.ts`,
      `python "${script}" $'\\'' ; rm -rf src \\'`,
      `python "${script}" # it's\nrm -rf src # '`,
      'git commit -am x',
      'git stash',
      'git push',
      'git reset --hard',
      'git checkout -- board.json',
      'rm board.json',
    ]) expect(bash(command), command).toBe('deny');
    // Only Bash is parsed as it runs it.
    expect(bash(`python "${script}"`, {}, 'PowerShell')).toBe('deny');
    expect(bash(`python "${script}"`, { mainWrites: undefined })).toBe('deny');
    // The same two tricks in any main folder.
    expect(isReadOnlyCommand("ls $'\\'' ; rm x \\'")).toBe(false);
    expect(isReadOnlyCommand("ls # it's\nrm x # '")).toBe(false);
    expect(isReadOnlyCommand("ls # the files\ngrep 'x$' a.txt")).toBe(true);
  });

  it('refuses to ask for too much', () => {
    const plan = (paths: string[], commands: string[] = []) => () => planMainWrites(root, { paths, commands });
    for (const p of ['.', '..', os.homedir(), '.git/hooks', '.claude', 'board/../..']) expect(plan([p]), p).toThrow();
    for (const c of ['python', 'python cards.py', 'git commit', `python "${script}" | sh`, `python "${path.join(root, 'board', 'run.py').split(path.sep).join('/')}"`]) expect(plan(['board'], [c]), c).toThrow();
  });
});

describe('while such a chat works', () => {
  it('nothing lands or merges until its turn ends, and what changed outside its places is said', async () => {
    let log: object[] = [];
    let working = false;
    const listeners = new Set<() => void>();
    const turn = (on: boolean): void => {
      working = on;
      log = [...log, {}];
      for (const l of listeners) l();
    };
    const chat = { id: 'c1', name: 'Cards', projectRoot: root, mainWrites: writes } as unknown as Workspace;
    const strayed: string[][] = [];
    const writers = new MainWriters({ store: { getState: () => ({ log }), subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)) } as never, chats: () => [chat], working: () => working, strayed: (_c, files) => void strayed.push([...files]) });
    await writers.free(root);
    // Yours before its turn: not its doing.
    writeFileSync(path.join(root, 'src', 'mine.ts'), 'mine\n');
    turn(true);
    expect(writers.writer(root)?.id).toBe('c1');
    let landed = false;
    const land = writers.free(root).then(() => (landed = true));
    // What it was before its turn is read while it begins: hold until then, as an agent's first step does.
    await (writers as unknown as { open: Map<string, Promise<unknown>> }).open.get('c1');
    writeFileSync(path.join(root, 'board', 'c1.md'), 'card\n');
    writeFileSync(path.join(root, 'src', 'a.ts'), 'committed by its script\n');
    sh('add', 'board', 'src/a.ts');
    sh('commit', '-qm', 'cards');
    writeFileSync(path.join(root, 'src', 'b.ts'), 'left there\n');
    expect(landed).toBe(false);
    turn(false);
    await land;
    expect(strayed.map((f) => f.sort())).toEqual([['src/a.ts', 'src/b.ts']]);
    await waitFor(() => writers.writer(root) === undefined);
    writers.stop();
  });
});
