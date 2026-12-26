import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type ReadyDeps, Readying } from '../src/machines/ready.js';
import { type ReadyRun, plasticTrouble, readyLine } from '../src/machines/ready-model.js';
import { CM_MISSING } from '../src/workspaces/plastic.js';
import { NO_ACCESS, shareableBranch } from '../src/workspaces/plastic-tasks.js';
import { type CmCall, fakeCm, verb } from './fake-cm.js';
import { waitFor } from './helpers.js';

/**
 * Get Ready for a Plastic project on another computer: its workspace made there from the server
 * with cm (never a shell clone), on the sender's branch, code only when the sender's tasks are.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ID = 'plastic:Cloud Repositories/My Game@team@unity';

function computer(answer: (args: readonly string[], cwd: string) => string | undefined = () => undefined) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-ready-plastic-')));
  dirs.push(home);
  const shell: string[] = [];
  const projects: Array<{ id: string; name: string; root: string }> = [];
  const copies: string[] = [];
  const cloaked: boolean[] = [];
  const { cm, calls } = fakeCm((args, cwd) => {
    if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
    if (args[0] === 'switch') cloaked.push(existsSync(path.join(cwd, 'cloaked.conf')));
    if (args[0] === 'status') return `/main@${ID.slice(8)} (cs:7 - head)\n`;
    return answer(args, cwd);
  });
  const deps: ReadyDeps = {
    name: () => 'build-box',
    home,
    platform: 'linux',
    sh: async (command) => (shell.push(command), { code: 127, out: 'not here' }),
    isDir: (d) => existsSync(d),
    mkdir: (d) => void mkdirSync(d, { recursive: true }),
    readFile: () => undefined,
    projects: () => projects,
    origin: async (root) => (root.endsWith('game-here') ? 'plastic:cloud repositories/my game@team@cloud' : undefined),
    addProject: async (dir) => (projects.push({ id: 'p-new', name: 'My Game', root: dir }), { id: 'p-new' }),
    workOutSetup: async () => undefined,
    setupHeld: async () => undefined,
    gh: async () => 'missing',
    system: async () => ({ platform: 'linux', sudo: false, nvm: false }),
    cm,
    setCopy: (id) => void copies.push(id),
  };
  return { deps, calls, shell, projects, copies, cloaked, home };
}

const settled = async (r: Readying, id: string): Promise<ReadyRun> => {
  await waitFor(() => ['done', 'failed', 'asking'].includes(r.status(id)!.state));
  return r.status(id)!;
};
const cmVerbs = (calls: readonly CmCall[]): string[] => calls.map((c) => verb(c));

describe('Get Ready for a Plastic project', () => {
  it('makes the workspace with cm on the sender’s branch, no shell clone, and adds it', async () => {
    const c = computer();
    const r = new Readying(c.deps);
    const started = r.start(ID, undefined, { branch: '/main/dev' });
    expect(readyLine(started)).toMatch(/build-box.*getting it from Plastic/);
    const done = await settled(r, started.id);
    expect(done).toMatchObject({ state: 'done', projectId: 'p-new', project: 'My-Game' });
    expect(cmVerbs(c.calls)).toEqual(['workspace create', 'switch br:/main/dev', 'status --header']);
    expect(c.calls[0]!.args[4]).toBe('rep:Cloud Repositories/My Game@team@unity');
    expect(done.path).toBe(`${c.home}/projects/My-Game`);
    expect(c.shell.some((s) => /clone/.test(s))).toBe(false);
    expect(c.copies).toEqual([]);
  });

  it('code only: the cloak file is there before the switch and stays; its tasks are code only too', async () => {
    const c = computer();
    const r = new Readying(c.deps);
    const done = await settled(r, r.start(ID, 'game', { branch: '/main', codeOnly: true }).id);
    expect(done.state).toBe('done');
    expect(c.cloaked).toEqual([true]);
    expect(existsSync(path.join(done.path!, 'cloaked.conf'))).toBe(true);
    expect(c.copies).toEqual(['p-new']);
  });

  it('a failed switch takes the workspace and its folder back, and says what to do', async () => {
    const c = computer((args) => {
      if (args[0] === 'switch') throw new Error('The repository couldn’t be found');
      return undefined;
    });
    const r = new Readying(c.deps);
    const failed = await settled(r, r.start(ID, 'game', { branch: '/main' }).id);
    expect(failed.state).toBe('failed');
    expect(failed.steps.find((s) => s.id === 'clone')!.error).toMatch(/sign-in can’t get at Cloud Repositories\/My Game@team@unity: ask its owner for access, then Get Ready again/);
    expect(cmVerbs(c.calls).at(-1)).toBe('workspace delete');
    expect(existsSync(path.join(c.home, 'projects', 'game'))).toBe(false);
    expect(c.projects).toEqual([]);
  });

  it('a project here already (any case, either server name) is skipped, with no cm call', async () => {
    const c = computer();
    c.projects.push({ id: 'p-here', name: 'game', root: '/somewhere/game-here' });
    const r = new Readying(c.deps);
    const done = await settled(r, r.start(ID, 'game', { branch: '/main' }).id);
    expect(done).toMatchObject({ state: 'done', projectId: 'p-here' });
    expect(c.calls).toEqual([]);
  });

  it('a branch name Beluga can’t read back is refused at once', () => {
    expect(() => new Readying(computer().deps).start(ID, 'game', { branch: "/main/my'branch" })).toThrow(/Rename it in Plastic/);
    // A space, and letters of any language, are fine (B2-102).
    for (const ok of ['/main/my branch', '/main/sanat işi', '/main/beluga-x']) expect(shareableBranch(ok)).toBe(true);
    for (const bad of ['/main/ lead', '/main/trail ', '/main/two  spaces', '/main/a@b', '/main/a#1', 'main']) expect(shareableBranch(bad)).toBe(false);
  });

  it('cm’s trouble in plain words', () => {
    expect(plasticTrouble(CM_MISSING, 'pi', 'game@team@unity').words).toMatch(/isn’t installed on pi/);
    expect(plasticTrouble('Error: invalid credentials for user', 'pi', 'game@team@unity').words).toMatch(/pi isn’t signed in/);
    expect(plasticTrouble('Connection timed out', 'pi', 'game@team@unity').words).toMatch(/pi can’t reach the Plastic server/);
    // cm 11.0.16's own refusals (localization/commontypes.*.txt, clientcommon.en.txt), each language it ships (B22-77).
    const refusals = [
      "The specified repository couldn't be found: game@team@unity.",
      "You don't have checkin permission for repository game@team@unity.",
      "You don't have read permission on /src/main.gd.",
      "You don't have permissions for operation rmrep.",
      "The workspace cannot be initialized with the given selector. Probably you don't have enough permission to load the initial changeset of the repository of the selector.",
      'Access denied',
      'No tiene permiso checkin en el repositorio game@team@unity.', 'No hay permiso para realizar la operación rmrep.', 'No se ha podido encontrar el repositorio: game.',
      'リポジトリ game の checkin の権限がありません。', '指定されたリポジトリが見つかりませんでした: game。',
      '리포지토리 game에 대한 checkin 권한이 없습니다.', '지정된 리포지토리를 찾을 수 없습니다: game.',
      '您没有存储库 game 的 checkin 权限。', '您无权执行操作 rmrep。', '无法找到指定的存储库：game。',
      '您對儲存庫 game 不具有 checkin 權限。', '您沒有進行作業 rmrep 的權限。', '找不到指定的儲存庫: game。',
    ];
    for (const text of refusals) {
      expect(NO_ACCESS.test(text), text).toBe(true);
      expect(plasticTrouble(text, 'pi', 'game@team@unity').words, text).toMatch(/ask its owner for access/);
    }
    // A read-only file here is not the repository saying no.
    expect(NO_ACCESS.test('Error: Access to the path C:\\game\\a.png is denied because the file is read-only')).toBe(false);
  });
});
