import { type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { type ProcRow, isTestRunner, keptBashInput, lockTargets, testProcessesIn } from '../src/workspaces/test-procs.js';

const W = '/w/kld-5-playwright-fix';
const row = (pid: number, ppid: number, line: string): ProcRow => ({ pid, ppid, line });

// Not on Windows: reads ps, which Windows doesn’t have.

describe.skipIf(process.platform === 'win32')('which processes are a worktree’s test runs', () => {
  it('judges the command, not the worktree’s name', () => {
    expect(isTestRunner(`node ${W}/node_modules/.bin/vitest run`, W)).toBe(true);
    expect(isTestRunner(`node ${W}/node_modules/@playwright/test/cli.js test`, W)).toBe(true);
    expect(isTestRunner(`node ${W}/src/server.js`, W)).toBe(false);
  });

  it('knows the demo daemon, however it was started; never the real one', () => {
    const tsx = `node --require ${W}/node_modules/tsx/dist/preflight.cjs --import file://${W}/node_modules/tsx/dist/loader.mjs`;
    expect(isTestRunner(`${tsx} src/cli.ts daemon --keep-alive demo`, W)).toBe(true);
    expect(isTestRunner(`node ${W}/dist/cli.js daemon demo`, W)).toBe(true);
    expect(isTestRunner('/Applications/Beluga.app/Contents/MacOS/node /Applications/Beluga.app/Contents/Resources/daemon/dist/cli.js daemon --keep-alive', W)).toBe(false);
    // Started from a terminal in a worktree that's now going away: it goes too.
    expect(testProcessesIn([row(30, 1, `${tsx} src/cli.ts daemon --keep-alive demo PWD=${W}`)], W, true)).toEqual([30]);
  });

  it("stops what this worktree's Claude started, and what's under it; not the rest", () => {
    const tag = ` KLAUD_WORKTREE=${W}`;
    const rows = [
      row(100, 1, `node ${W}/node_modules/.bin/vitest run${tag} PATH=/bin`),
      row(101, 100, 'node worker.js'), // its worker
      row(200, 1, `node ${W}/node_modules/.bin/vitest run`), // yours, in a terminal
      row(300, 1, `node ${W}/node_modules/.bin/vite --port 5173${tag}`), // a dev server Claude started and left
      row(400, 1, `node ${W}/node_modules/.bin/vite --port 14321${tag} KLAUD_E2E_RUN=1-a`), // an e2e's vite
      row(500, 1, `node /w/other/node_modules/.bin/vitest KLAUD_WORKTREE=/w/other`), // another worktree
      row(600, 1, `node /x/vitest KLAUD_WORKTREE=${W}-2`), // a worktree whose name starts the same
    ];
    expect(testProcessesIn(rows, W).sort()).toEqual([100, 101, 300, 400]);
  });

  it("stops what Claude's Bash left running, whatever it's called; never Claude Code or what it runs itself", () => {
    const tag = ` KLAUD_WORKTREE=${W}`;
    const shell = (cmd: string) => `/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1-abc.sh 2>/dev/null || true && eval '${cmd}' < /dev/null${tag}`;
    const rows = [
      row(10, 9, `/Applications/Klaud.app/Contents/Resources/daemon/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude --output-format stream-json${tag}`),
      row(11, 10, `node /Users/me/mcp/server.js${tag}`), // an MCP server Claude Code runs
      row(20, 10, shell('npm run dev')), // run_in_background: its shell is still there
      row(21, 20, `npm run dev${tag}`),
      row(22, 21, `node ${W}/node_modules/.bin/next dev${tag}`),
      row(12, 9, `node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js --output-format stream-json${tag}`),
      row(30, 1, `node server.js${tag} CLAUDE_CODE_EXECPATH=/x/claude-agent-sdk-darwin-arm64/claude`), // `node server.js &`: orphaned once the shell exited
      row(31, 30, 'node worker.js'),
      row(41, 1, `node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js${tag}`),
      row(40, 1, `/Applications/Klaud.app/Contents/Resources/daemon/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude --output-format stream-json${tag}`), // a Claude Code a crash orphaned
      row(50, 1, `node server.js KLAUD_WORKTREE=/w/other`), // another worktree's
      row(60, 1, 'npm run dev'), // yours, in a terminal
    ];
    expect(testProcessesIn(rows, W).sort((a, b) => a - b)).toEqual([20, 21, 22, 30, 31]);
  });

  it('never spares a test run or an e2e, even marked KLAUD_KEEP=1, nor what runs under one', () => {
    const tag = ` KLAUD_WORKTREE=${W}`;
    const rows = [
      row(10, 1, `node ${W}/node_modules/.bin/vitest run${tag} KLAUD_KEEP=1`), // a test run marked to keep
      row(20, 1, `node ${W}/scripts/e2e-lock.mjs -- playwright test${tag} KLAUD_KEEP=1`), // the e2e lock holder
      row(21, 20, `node ${W}/node_modules/.bin/vite --port 14321${tag} KLAUD_KEEP=1 KLAUD_E2E_RUN=1-a`), // its vite
      row(22, 20, `node ${W}/src/cli.ts daemon${tag} KLAUD_KEEP=1`), // its daemon: under the e2e
      row(30, 1, `node server.js${tag} KLAUD_KEEP=1`), // a server kept on purpose
    ];
    expect(testProcessesIn(rows, W).sort((a, b) => a - b)).toEqual([10, 20, 21, 22]);
  });
});

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
});

// Not on Windows: reads ps, which Windows doesn’t have.

describe.skipIf(process.platform === 'win32')('a stale e2e lock never stops someone else’s process', () => {
  const run = { pid: 4100, worktree: '/w/kld-39', id: 'r9', groups: [4100, 4200], daemon: 4300, file: '/tmp/lock.json' };

  it('its pid reused after a reboot (another program now): nothing from the lock, groups and daemon pid included', () => {
    const rows: ProcRow[] = [
      { pid: 4100, ppid: 1, line: '/Applications/Safari.app/Contents/MacOS/Safari' },
      { pid: 4300, ppid: 1, line: '/usr/sbin/cupsd -l' },
    ];
    expect(lockTargets(run, rows)).toEqual({ pids: [], groups: [] });
    // Another worktree's e2e-lock on that pid isn't this run either.
    expect(lockTargets(run, [{ pid: 4100, ppid: 1, line: 'node scripts/e2e-lock.mjs vitest PWD=/w/kld-12' }])).toEqual({ pids: [], groups: [] });
  });

  it('a daemon pid that isn’t tagged with the run is spared even while the run is there', () => {
    const rows: ProcRow[] = [
      { pid: 4100, ppid: 1, line: 'node scripts/e2e-lock.mjs playwright test PWD=/w/kld-39/packages/mac' },
      { pid: 4300, ppid: 1, line: 'node my-own-server.js' },
    ];
    expect(lockTargets(run, rows).pids).toEqual([4100]);
  });
});

describe.runIf(process.platform === 'darwin')('stopping them for real', () => {
  it('makes a kept Bash call outlive the turn: the mark exported, a background one detached', () => {
    expect(keptBashInput('Bash', { command: 'npm run dev &' }, '/l.log')).toBeUndefined();
    expect(keptBashInput('Read', { command: 'BELUGA_KEEP=1 x' }, '/l.log')).toBeUndefined();
    expect(keptBashInput('Bash', { command: 'BELUGA_KEEP=1 cd app && npm run dev &' }, '/l.log')).toEqual({ command: 'export BELUGA_KEEP=1; BELUGA_KEEP=1 cd app && npm run dev &' });
    const bg = keptBashInput('Bash', { command: 'BELUGA_KEEP=1 npm run dev', run_in_background: true, description: 'Dev' }, "/it's.log");
    expect(bg).toMatchObject({ run_in_background: false, description: 'Dev' });
    expect(String(bg?.command)).toContain(`nohup "\${SHELL:-/bin/sh}" -c 'BELUGA_KEEP=1 npm run dev' > '/it'\\''s.log' 2>&1 < /dev/null &`);
    expect(String(bg?.command)).not.toContain('\n');
  });
});
