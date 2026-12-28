import { describe, expect, it } from 'vitest';
import { keepsRunning, mayLeaveProcesses } from '../src/workspaces/test-procs.js';

describe('which commands may leave processes running', () => {
  it('test runners, e2e, dev servers, watchers and anything in the background; not everyday commands', () => {
    for (const c of ['npm test', 'npx vitest run tests/a.test.ts', 'npm run test:e2e', 'npx playwright test', 'npm run dev -- vite', 'node scripts/e2e-lock.mjs']) expect(mayLeaveProcesses(c)).toBe(true);
    // Not test-like names: a dev server, a server script, a watcher, anything put in the background.
    for (const c of ['npm run dev', 'node server.js', 'npm start', 'pnpm serve', 'tsc --watch', 'python3 -m http.server 8000', 'sleep 100 &', 'nohup ./run.sh > out.log 2>&1', 'cd app && ./bin/api & echo started'])
      expect(mayLeaveProcesses(c), c).toBe(true);
    for (const c of ['git status', 'ls -la', 'npx tsc --noEmit', 'cat src/latest.ts', 'npm run build && echo ok', 'node build.js 2>&1 | tail -5', 'make all &> build.log']) expect(mayLeaveProcesses(c), c).toBe(false);
    expect(mayLeaveProcesses('sleep 100', true)).toBe(true);
    expect(mayLeaveProcesses(undefined)).toBe(false);
  });

  it('judges what a command runs, not words in its paths or output', () => {
    // Everyday commands that only mention dev, server, test: no ps at the turn's end.
    for (const c of [
      'git status 2>/dev/null',
      'cat src/server.ts',
      'ls packages/mac/e2e 2>/dev/null | head',
      'grep -rn "startServer" src/server tests',
      'sed -n 1,40p tests/test-procs.test.ts',
      'git commit -m "start the dev server faster"',
      'echo "npm run dev"',
      'npx tsc --noEmit -p packages/mac 2>/dev/null',
      'node build.js > /dev/null 2>&1',
      'bun install',
    ])
      expect(mayLeaveProcesses(c), c).toBe(false);
    // What really starts something: in the background, or a test runner, server, watcher.
    for (const c of [
      'node server.js &',
      'node server.js > /dev/null 2>&1 &',
      'PORT=3000 npm run dev',
      'npx --yes vitest run tests/a.test.ts',
      'pnpm exec playwright test',
      'npx tsc --watch',
      'bun server.ts',
      'bun test',
      'npx tsx src/cli.ts daemon --keep-alive demo',
      'node --test',
      'cd packages/mac && npm run test:e2e',
      'env NODE_ENV=dev nohup ./run.sh',
    ])
      expect(mayLeaveProcesses(c), c).toBe(true);
    expect(mayLeaveProcesses('cat src/server.ts', true)).toBe(true); // run_in_background
  });
});

describe('what is kept running on purpose', () => {
  it('a command that says so (KLAUD_KEEP=1)', () => {
    for (const c of ['KLAUD_KEEP=1 npm run dev &', 'cd app && KLAUD_KEEP=1 node server.js &']) expect(keepsRunning(c), c).toBe(true);
    for (const c of ['npm run dev &', 'echo KLAUD_KEEP=10', undefined]) expect(keepsRunning(c), String(c)).toBe(false);
  });
});
