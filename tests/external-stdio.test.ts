import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMcp } from '../src/cli/mcp.js';
import type { ExternalToolDef } from '../src/external/adapters/mcp-tools.js';
import { ExternalService } from '../src/external/service.js';

const tool: ExternalToolDef = { name: 'beluga_capabilities', description: 'test', inputSchema: {}, resolve: () => ({ target: '', inScope: true }), run: (_args, grant) => ({ level: grant.level }) };

let dir: string;
let service: ExternalService;
const cards: string[] = [];
let answer: 'yes' | 'no' = 'yes';

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'external-stdio-'));
  cards.length = 0;
  answer = 'yes';
  service = new ExternalService({ configFile: path.join(dir, 'external.json'), grantFile: path.join(dir, 'grants.json'), auditFile: path.join(dir, 'audit.jsonl'), port: 0, tools: [tool], ask: async (title) => { cards.push(title); return answer; } });
  await service.setEnabled(true);
});
afterEach(async () => {
  await service.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('beluga mcp stdio', () => {

  it('makes no grant when the owner says no', async () => {
    answer = 'no';
    await expect(service.localToken('Local model', { level: 'ask', projects: [] })).rejects.toThrow(/Declined/);
    expect(service.grants.list()).toEqual([]);
  });

  it('refuses to start with no token in the environment', async () => {
    delete process.env.BELUGA_MCP_TOKEN;
    await expect(runMcp(['stdio'], () => undefined)).rejects.toThrow(/BELUGA_MCP_TOKEN/);
  });
});
