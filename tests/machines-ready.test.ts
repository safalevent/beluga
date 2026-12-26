import { describe, expect, it } from 'vitest';
import { type ReadyDeps, Readying, userEnv } from '../src/machines/ready.js';
import { type ReadyRun, type ReadySystem, installPlan, needsOf, readyLine, satisfies, toolWords } from '../src/machines/ready-model.js';
import { cloneableOrigin, githubSlug, publicOrigin, repoKey, repoName, sameRepo } from '../src/shared/repo-key.js';
import { waitFor } from './helpers.js';

/**
 * Getting a computer ready for a project (BLG-787): the repository however its origin is written,
 * what a project needs from its files, what's missing and how it's installed there (a user-level
 * way first, sudo only when allowed), the projects folder per system, git's errors in plain words,
 * and a run step by step on a pretend computer.
 */

describe('one repository however it’s written', () => {
  it.each([
    ['git@github.com:Kayra/bob-api.git', 'github.com/kayra/bob-api', 'bob-api', 'Kayra/bob-api'],
    ['https://github.com/Kayra/bob-api', 'github.com/kayra/bob-api', 'bob-api', 'Kayra/bob-api'],
    ['ssh://git@github.com/Kayra/bob-api.git', 'github.com/kayra/bob-api', 'bob-api', 'Kayra/bob-api'],
    ['https://gitlab.com/group/sub/app.git', 'gitlab.com/group/sub/app', 'app', undefined],
  ])('%s', (origin, key, name, slug) => {
    expect(repoKey(origin)).toBe(key);
    expect(repoName(origin)).toBe(name);
    expect(githubSlug(origin)).toBe(slug);
    expect(cloneableOrigin(origin)).toBe(true);
  });

  it('never hands git an option or something that isn’t an address', () => {
    expect(cloneableOrigin('--upload-pack=touch /tmp/x')).toBe(false);
    expect(cloneableOrigin('file:///etc')).toBe(false);
    expect(cloneableOrigin('https://github.com/a/b c')).toBe(false);
    expect(sameRepo('git@github.com:a/b.git', 'https://github.com/A/B')).toBe(true);
  });
});

describe('an origin fit to send (BLG-1434)', () => {
  it('takes a token or password out of a URL and keeps an scp address', () => {
    expect(publicOrigin('https://x-access-token:ghp_SECRET@github.com/o/r.git')).toBe('https://github.com/o/r.git');
    expect(publicOrigin('git@github.com:o/r.git')).toBe('git@github.com:o/r.git');
    expect(publicOrigin('/a/local/folder')).toBeUndefined();
  });
});

describe('what a project needs', () => {
  it.each([
    ['.nvmrc and a pnpm lockfile', { '.nvmrc': '20\n', 'package.json': '{}', 'pnpm-lock.yaml': '' }, ['Node 20', 'pnpm']],
    ['packageManager says yarn', { 'package.json': '{"packageManager":"yarn@4.1.0"}' }, ['Node', 'Yarn']],
    ['.tool-versions', { '.tool-versions': 'nodejs 20.11.0\npython 3.12.1\n' }, ['Node 20.11', 'Python 3.12']],
    ['go.mod', { 'go.mod': 'module x\n\ngo 1.22\n' }, ['Go 1.22 or later']],
  ])('%s', (_case, files, words) => {
    expect(needsOf(files).map((n) => toolWords(n))).toEqual(words);
  });

  it.each([
    [{ version: '20' }, 'v18.19.0', false],
    [{ version: '>=18' }, 'v20.1.0', true],
    [{ version: '>=1.22' }, 'go1.21.5', false],
    [{ version: '3.12' }, '3.11.9', false],
    [{ version: 'lts/*' }, 'v16.0.0', true],
    [{}, undefined, false],
  ])('%j with %s: %s', (need, have, ok) => {
    expect(satisfies(need, have === undefined ? undefined : (/(\d+\.\d+(?:\.\d+)?)/.exec(have)?.[1] ?? have))).toBe(ok);
  });
});

describe('installing what’s missing, the system’s own way', () => {
  const ubuntu: ReadySystem = { platform: 'linux', release: 'Ubuntu 24.04', pkg: 'apt', sudo: false, nvm: false };
  const mac: ReadySystem = { platform: 'macos', pkg: 'brew', sudo: false, nvm: true };
  const missing = (tool: Parameters<typeof toolWords>[0]['tool'], version?: string) => ({ need: { tool, ...(version ? { version } : {}), from: 'x' }, words: toolWords({ tool, ...(version ? { version } : {}) }) });

  it('Go has no user-level way: brew on a Mac, apt with sudo only when sudo works without asking', () => {
    expect(installPlan(missing('go'), mac)).toMatchObject({ can: true, sudo: false, command: 'brew install go' });
    const noSudo = installPlan(missing('go'), ubuntu);
    expect(noSudo).toMatchObject({ can: false, sudo: true });
    expect(noSudo.why).toBe('Go needs an administrator there: run `sudo apt-get install -y golang-go`');
    expect(installPlan(missing('go'), { ...ubuntu, sudo: true })).toMatchObject({ can: true, command: 'sudo -n apt-get install -y golang-go' });
    expect(installPlan(missing('go'), { ...ubuntu, pkg: 'dnf', sudo: true }).command).toBe('sudo -n dnf install -y golang');
    expect(installPlan(missing('go'), { ...ubuntu, pkg: 'apk', sudo: true }).command).toBe('sudo -n apk add go');
  });
});

describe('a run on a pretend computer', () => {
  function computer(over: Partial<ReadyDeps> & { tools?: Record<string, string>; cloneFails?: string } = {}) {
    const ran: string[] = [];
    const dirs = new Set<string>(['/home/k']);
    const files: Record<string, string> = {};
    const projects: Array<{ id: string; name: string; root: string }> = [];
    const tools = { ...over.tools };
    const deps: ReadyDeps = {
      name: () => 'build-box',
      home: '/home/k',
      platform: 'linux',
      sh: async (raw, opts) => {
        // Setup's step markers (BLG-1457) aren't what's being tested here.
        const command = raw.replace(/printf '\\033\]7799;[^']*' && /g, '');
        ran.push(command);
        if (command === 'npm ci') return tools.node ? { code: 0, out: `ran in ${opts?.cwd}` } : { code: 127, out: 'npm: command not found' };
        if (command.includes(' clone ')) {
          if (over.cloneFails) return { code: 128, out: over.cloneFails };
          dirs.add('/home/k/projects/bob-api');
          files['/home/k/projects/bob-api/.nvmrc'] = '20\n';
          files['/home/k/projects/bob-api/package.json'] = '{}';
          files['/home/k/projects/bob-api/package-lock.json'] = '';
          return { code: 0, out: '' };
        }
        if (command.includes('nvm install 20')) {
          tools.node = 'v20.11.1';
          return { code: 0, out: '' };
        }
        const version = /^(\w+)/.exec(command)?.[1];
        const tool = version === 'python3' ? 'python' : version === 'bundle' ? 'bundler' : version;
        if (tool && tools[tool]) return { code: 0, out: tools[tool]! };
        return { code: 127, out: `${version}: command not found` };
      },
      isDir: (d) => dirs.has(d),
      mkdir: (d) => void dirs.add(d),
      readFile: (f) => files[f],
      projects: () => projects,
      origin: async (root) => (root === '/home/k/projects/landing' ? 'git@github.com:k/landing.git' : undefined),
      addProject: async (dir) => {
        projects.push({ id: 'p-new', name: 'bob-api', root: dir });
        return { id: 'p-new' };
      },
      workOutSetup: async () => 'npm ci',
      setupHeld: async () => undefined,
      gh: async () => 'signed_in',
      system: async () => ({ platform: 'linux', pkg: 'apt', sudo: false, nvm: false }),
      ...over,
    };
    return { deps, ran, projects };
  }
  const settled = async (r: Readying, id: string, states: ReadonlyArray<ReadyRun['state']>): Promise<ReadyRun> => {
    // Ready comes before its setup ends (BLG-1457): these wait for both.
    await waitFor(() => states.includes(r.status(id)!.state) && !r.status(id)!.setupRunning);
    return r.status(id)!;
  };

  it('clones a missing project into ~/projects with gh, names a missing Node, installs it only once asked, then works out setup', async () => {
    const c = computer();
    const r = new Readying(c.deps);
    const started = r.start('git@github.com:Kayra/bob-api.git');
    expect(readyLine(started)).toBe('Getting build-box ready: its folder, cloning, tools, setup');
    const asking = await settled(r, started.id, ['asking', 'failed', 'done']);
    expect(asking.state).toBe('asking');
    expect(c.ran.some((cmd) => cmd === "gh repo clone 'Kayra/bob-api' '/home/k/projects/bob-api'")).toBe(true);
    expect(asking.path).toBe('/home/k/projects/bob-api');
    expect(asking.steps.find((s) => s.id === 'folder')).toMatchObject({ state: 'done', detail: '~/projects' });
    expect(asking.steps.find((s) => s.id === 'tools')).toMatchObject({ state: 'asking', detail: 'Missing on build-box: Node 20' });
    expect(asking.missing?.[0]).toMatchObject({ tool: 'node', can: true, sudo: false });
    // Nothing installed before you said so.
    expect(c.ran.some((cmd) => cmd.includes('nvm install'))).toBe(false);
    expect(readyLine(asking)).toBe('build-box needs tools installed first');

    r.install(started.id);
    const done = await settled(r, started.id, ['done', 'failed']);
    expect(done.state).toBe('done');
    expect(c.ran.some((cmd) => cmd.includes('nvm install 20'))).toBe(true);
    expect(done.steps.find((s) => s.id === 'tools')).toMatchObject({ state: 'done', label: 'Node 20' });
    expect(done.steps.find((s) => s.id === 'setup')).toMatchObject({ state: 'done', label: 'Setup: npm ci' });
    // Setup ran once, in the project's folder, after the tools were there.
    expect(c.ran.filter((cmd) => cmd === 'npm ci')).toHaveLength(1);
    expect(c.ran.indexOf('npm ci')).toBeGreaterThan(c.ran.findIndex((cmd) => cmd.includes('nvm install 20')));
    expect(done).toMatchObject({ projectId: 'p-new', setup: 'npm ci' });
    expect(readyLine(done)).toBe('build-box is ready');
  });

  it('a project already there is found by its origin, not cloned again', async () => {
    const c = computer({ tools: { node: 'v20.1.0' } });
    c.projects.push({ id: 'p-landing', name: 'landing', root: '/home/k/projects/landing' });
    const r = new Readying(c.deps);
    const run = r.start('https://github.com/k/landing');
    const done = await settled(r, run.id, ['done', 'failed', 'asking']);
    expect(done).toMatchObject({ state: 'done', projectId: 'p-landing' });
    expect(done.steps.find((s) => s.id === 'clone')).toMatchObject({ state: 'skipped', label: 'landing is here' });
    expect(c.ran.some((cmd) => cmd.includes('clone'))).toBe(false);
  });

  it('a clone GitHub refuses says so in plain words, with Sign In There', async () => {
    const c = computer({ gh: async () => 'signed_out', cloneFails: 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.' });
    const r = new Readying(c.deps);
    const run = r.start('git@github.com:Kayra/bob-api.git');
    const failed = await settled(r, run.id, ['failed', 'done']);
    expect(failed.state).toBe('failed');
    expect(c.ran.some((cmd) => cmd.startsWith('GIT_TERMINAL_PROMPT=0 git clone '))).toBe(true);
    expect(failed.steps.find((s) => s.id === 'clone')).toMatchObject({ state: 'failed', error: 'build-box isn’t signed in to GitHub, so it can’t get the repository', fix: { words: 'Sign In There', command: 'gh auth login' } });
    expect(readyLine(failed)).toBe('build-box couldn’t get ready: build-box isn’t signed in to GitHub, so it can’t get the repository');
  });

  it('a setup that fails there gets one for that system; when that fails too, it’s ready without it and says so (BLG-1419)', async () => {
    const asked: string[] = [];
    const troubles: string[] = [];
    const fixed = computer({ tools: { node: 'v20.1.0' }, workOutSetup: async () => 'make setup', fixSetup: async (_p, failed, _out, system) => (asked.push(`${failed} on ${system}`), { command: 'npm ci' }) });
    const r1 = new Readying(fixed.deps);
    const ok = await settled(r1, r1.start('git@github.com:Kayra/bob-api.git').id, ['done', 'failed']);
    expect(ok).toMatchObject({ state: 'done', setup: 'npm ci' });
    expect(asked).toEqual(['make setup on Linux, packages with apt, no sudo']);

    const stuck = computer({ tools: { node: 'v20.1.0' }, workOutSetup: async () => 'make setup', fixSetup: async () => undefined, setupTrouble: (_p, words) => void troubles.push(words) });
    const r2 = new Readying(stuck.deps);
    const done = await settled(r2, r2.start('git@github.com:Kayra/bob-api.git').id, ['done', 'failed']);
    expect(done.state).toBe('done');
    expect(done.steps.find((s) => s.id === 'setup')).toMatchObject({ state: 'failed', error: 'Failed: make: command not found' });
    expect(troubles).toEqual(['`make setup` failed on build-box (make: command not found)']);
    expect(readyLine(done)).toBe('build-box is ready, without its setup');
  });

  it('is ready without its setup when that may not run there, and nothing of it runs', async () => {
    const c = computer({ tools: { node: 'v20.1.0' }, workOutSetup: async () => 'make setup', setupHeld: async () => 'You said no to this command' });
    const r = new Readying(c.deps);
    const id = r.start('git@github.com:Kayra/bob-api.git').id;
    await waitFor(() => r.status(id)!.state === 'done' && !r.status(id)!.setupRunning);
    expect(r.status(id)!.steps.find((s) => s.id === 'setup')).toMatchObject({ state: 'skipped', detail: 'You said no to this command' });
    expect(c.ran.some((cmd) => cmd.includes('make setup'))).toBe(false);
  });

  it('runs one setup in a folder at a time, however often and under whatever address it is asked for while the card waits', async () => {
    let allow!: () => void;
    const card = new Promise<undefined>((resolve) => (allow = () => resolve(undefined)));
    let [now, most, times] = [0, 0, 0];
    const over: Partial<ReadyDeps> = { setupHeld: () => card, origin: async (root) => (root.endsWith('bob-api') ? 'git@github.com:Kayra/bob-api.git' : undefined) };
    const c = computer({ tools: { node: 'v20.1.0' }, ...over });
    c.projects.push({ id: 'p-new', name: 'bob-api', root: '/home/k/projects/bob-api' });
    const deps: ReadyDeps = {
      ...c.deps,
      sh: async (command, opts) => {
        if (!command.endsWith('npm ci')) return c.deps.sh(command, opts);
        times++;
        most = Math.max(most, ++now);
        await new Promise((resolve) => setImmediate(resolve));
        now--;
        return { code: 0, out: '' };
      },
    };
    const r = new Readying(deps);
    const ids: string[] = [];
    for (let n = 0; n < 3; n++) {
      ids.push(r.start('git@github.com:Kayra/bob-api.git').id);
      await waitFor(() => r.status(ids.at(-1)!)!.state === 'done');
    }
    // The same project as one that is here already (sent by a member's computer): another run, the same folder.
    ids.push(r.startHere(c.projects[0]!, 'kay').id);
    await waitFor(() => r.status(ids.at(-1)!)!.state === 'done');
    allow();
    await waitFor(() => ids.every((id) => !r.status(id)!.setupRunning));
    expect([new Set(ids).size, times, most]).toEqual([2, 1, 1]);
  });

  it('a yes from the computer that asked stands for the card, for that run; its “no yes there” shows the card at once', async () => {
    const origin = 'git@github.com:Kayra/bob-api.git';
    const cards: string[] = [];
    let takes = true;
    const c = computer({ tools: { node: 'v20.1.0' }, setupAsks: () => true, setupTakesYes: () => takes, setupHeld: async (_p, command) => (cards.push(command), 'You said no to this command') });
    const r = new Readying(c.deps);
    const asked = async (said: boolean | undefined, command = 'npm ci'): Promise<ReadyRun> => {
      r.expectSay(origin);
      const id = r.start(origin).id;
      await waitFor(() => r.status(id)!.state === 'done');
      expect(r.setupHeldAt(origin)).toEqual({ run: id, command: 'npm ci' });
      if (said !== undefined) expect(r.say(id, command, said)).toBe(said && takes && command === 'npm ci');
      if (command !== 'npm ci') r.say(id, 'npm ci', false);
      await waitFor(() => !r.status(id)!.setupRunning);
      return r.status(id)!;
    };
    expect((await asked(true)).setup).toBe('npm ci');
    expect([cards, r.setupHeldAt(origin)]).toEqual([[], undefined]);
    await asked(false);
    expect(cards).toEqual(['npm ci']);
    expect(r.setupHeldAt(origin)).toMatchObject({ command: 'npm ci', why: 'You said no to this command' });
    // For another command it says nothing about this one.
    await asked(true, 'npm ci && ./x.sh');
    expect(cards).toHaveLength(2);
    // A No here since then wins.
    r.expectSay(origin);
    const id = r.start(origin).id;
    await waitFor(() => r.status(id)!.state === 'done');
    takes = false;
    expect(r.say(id, 'npm ci', true)).toBe(false);
    await waitFor(() => cards.length === 3);
  });

  it('waits for that yes however long its agent looks, and under whatever address the project came before', async () => {
    let now = 1_000;
    const cards: string[] = [];
    const c = computer({ tools: { node: 'v20.1.0' }, now: () => now, workOutSetup: async () => ((now += 60_000), 'npm ci'), setupAsks: () => true, setupTakesYes: () => true, setupHeld: async (_p, command) => (cards.push(command), 'no') });
    const r = new Readying(c.deps);
    r.expectSay('https://github.com/Kayra/bob-api.git', true);
    const origin = 'git@github.com:Kayra/bob-api.git';
    r.expectSay(origin);
    const { id } = r.start(origin);
    await waitFor(() => r.status(id)!.state === 'done');
    r.expectSay(origin, true);
    expect(r.say(id, 'npm ci', true)).toBe(true);
    await waitFor(() => !r.status(id)!.setupRunning);
    expect([cards, r.status(id)!.setup]).toEqual([[], 'npm ci']);
  });

  it('keeps a run whose card waits however many others come, and one whose shell could not start is over', async () => {
    const origins = ['git@github.com:k/a.git', 'git@github.com:k/b.git'];
    let allow!: () => void;
    const card = new Promise<undefined>((resolve) => (allow = () => resolve(undefined)));
    let fails = 0;
    const over: Partial<ReadyDeps> = { setupHeld: (p) => (p === 'a' ? card : Promise.resolve(undefined)), origin: async (root) => origins.find((o) => o.includes(`${root.slice(-2)}.git`)) };
    const c = computer({ tools: { node: 'v20.1.0' }, ...over });
    for (const id of ['a', 'b']) c.projects.push({ id, name: id, root: `/w/${id}` });
    const r = new Readying({ ...c.deps, sh: async (command, opts) => (command.endsWith('npm ci') && fails-- > 0 ? Promise.reject(new Error('spawn ENOMEM')) : c.deps.sh(command, opts)) });
    const waits = r.start(origins[0]!).id;
    await waitFor(() => r.status(waits)?.state === 'done');
    for (let n = 0; n < 25; n++) await settled(r, r.start(origins[1]!).id, ['done']);
    allow();
    expect(await settled(r, waits, ['done'])).toMatchObject({ setup: 'npm ci' });
    fails = 1;
    expect((await settled(r, r.start(origins[1]!).id, ['failed'])).state).toBe('failed');
    expect(await settled(r, r.start(origins[1]!).id, ['done'])).toMatchObject({ setup: 'npm ci' });
  });

  it('is ready while its setup still runs: the work starts, its setup is held for the worktree, and progress shows the step (BLG-1457)', async () => {
    let finish!: () => void;
    const held: Array<{ projectId: string; done: Promise<void> }> = [];
    const c = computer({ tools: { node: 'v20.1.0' }, workOutSetup: async () => 'npm ci && npm ci --prefix packages/app' });
    const sh = c.deps.sh;
    const deps: ReadyDeps = {
      ...c.deps,
      holdSetup: (projectId, setup) => void held.push({ projectId, done: setup.done }),
      sh: async (command, opts) => {
        if (!command.includes('npm ci --prefix packages/app')) return sh(command, opts);
        opts?.onOutput?.('\u001b]7799;beluga-step=2/2\u0007added 812 packages in 41s\n');
        await new Promise<void>((resolve) => (finish = resolve));
        return { code: 0, out: 'added 812 packages in 41s\n' };
      },
    };
    const r = new Readying(deps);
    const id = r.start('git@github.com:Kayra/bob-api.git').id;
    await waitFor(() => r.status(id)!.state === 'done' && finish !== undefined);
    const ready = r.status(id)!;
    expect(ready).toMatchObject({ state: 'done', setupRunning: true, projectId: 'p-new' });
    expect(readyLine(ready)).toBe('build-box is ready. Its setup goes on in the background');
    expect(held.map((h) => h.projectId)).toEqual(['p-new']);
    // The step is told the way a person reads it, and npm's network checks are off for it.
    await waitFor(() => (r.status(id)!.steps.find((s) => s.id === 'setup')?.progress?.tail.length ?? 0) > 0);
    const step = r.status(id)!.steps.find((s) => s.id === 'setup')!;
    expect(step.progress).toMatchObject({ step: 2, tail: ['added 812 packages in 41s'] });
    let settledSetup = false;
    void held[0]!.done.then(() => (settledSetup = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settledSetup).toBe(false);
    finish();
    await held[0]!.done;
    expect(r.status(id)).toMatchObject({ setupRunning: false, setup: 'npm ci && npm ci --prefix packages/app' });
    expect(r.status(id)!.steps.find((s) => s.id === 'setup')).toMatchObject({ state: 'done' });
  });

  it('refuses an origin that isn’t a git address, and gives the same run while one is going', () => {
    const r = new Readying(computer().deps);
    expect(() => r.start('--upload-pack=x')).toThrow();
    const a = r.start('git@github.com:Kayra/bob-api.git');
    expect(r.start('https://github.com/kayra/bob-api').id).toBe(a.id);
  });
});

describe('the user’s own environment for its commands (BLG-842)', () => {
  it('drops what npm set for Beluga itself, and sets the user’s home', () => {
    const env = userEnv({ PATH: '/usr/bin', npm_config_prefix: '/opt/homebrew', npm_lifecycle_event: 'dev', NPM_CONFIG_CACHE: '/x', LANG: 'en_US.UTF-8' }, '/home/kay');
    expect(env).toEqual({ PATH: '/usr/bin', LANG: 'en_US.UTF-8', HOME: '/home/kay', GIT_TERMINAL_PROMPT: '0' });
  });

  it('loads nvm without using a Node (it has none yet right after installing)', () => {
    const plan = installPlan({ need: { tool: 'node', version: '20', from: '.nvmrc' }, words: 'Node 20' }, { platform: 'linux', sudo: false, nvm: false });
    expect(plan.command).toContain('. "$HOME/.nvm/nvm.sh" --no-use && nvm install 20');
  });
});
