import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { looksLikeToken, useClaudeToken } from '../src/cli/claude.js';
import { clearDaemonInfo, releaseLock } from '../src/daemon/files.js';
import { type RunningDaemon } from '../src/daemon/main.js';
import type { SocketClient } from '../src/ipc/socket-client.js';
import './no-public-peers.js';

const TOKEN = `sk-ant-oat01-${'Q'.repeat(90)}`;

const running: RunningDaemon[] = [];
const clients: SocketClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const d of running.splice(0)) await d.stop();
  clearDaemonInfo();
  releaseLock();
});

describe('Claude’s token for the daemon', () => {
  it('goes into the daemon’s environment, unless one is set', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-token-')), 'claude-token');
    writeFileSync(file, `${TOKEN}\n`, { mode: 0o600 });
    const env: NodeJS.ProcessEnv = {};
    expect(useClaudeToken(env, file)).toBe(true);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    const own: NodeJS.ProcessEnv = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-mine' };
    expect(useClaudeToken(own, file)).toBe(false);
    expect(own.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-mine');
    expect(looksLikeToken('sk-ant-oat01-short')).toBe(false);
    expect(looksLikeToken(` ${TOKEN}\n`)).toBe(true);
  });
});
