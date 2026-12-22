import { vi } from 'vitest';
import { claudeRuntime } from '../src/agent/runtime/claude/index.js';
import { createCodexRuntime } from '../src/agent/runtime/codex/index.js';
import { createOpenCodeRuntime } from '../src/agent/runtime/opencode/index.js';
import { ScriptedOpenCode } from '../src/agent/runtime/opencode/scripted.js';
import { createCopilotRuntime } from '../src/agent/runtime/copilot/index.js';
import { ScriptedCopilot } from '../src/agent/runtime/copilot/scripted.js';
import { createAntigravityRuntime } from '../src/agent/runtime/antigravity/index.js';
import { ScriptedAgy } from '../src/agent/runtime/antigravity/scripted.js';
import { FakeClaude } from './fake-claude.js';
import { FakeCodex } from './fake-codex.js';
import { createFakeRuntime } from './fake-runtime.js';
import { runtimeConformance } from './runtime-conformance.js';

// Claude Code behind a scripted Agent SDK `query` (fake-claude.ts): the real runner, hooks and all.
const claude = vi.hoisted(() => ({ query: undefined as unknown as (args: unknown) => unknown }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({ ...(await original<object>()), query: (args: unknown) => claude.query(args) }));
claude.query = new FakeClaude().query as (args: unknown) => unknown;

// The same suite for every runtime: the in-memory reference, Claude through its SDK, Codex over
// a scripted app-server, OpenCode over a scripted `opencode acp`, Copilot over a scripted
// `copilot --acp` and Antigravity over a scripted `agy acp`. Live runs (a signed-in Claude Code, Codex or Copilot, an installed OpenCode) are waived (BLG-475).
runtimeConformance('fake', createFakeRuntime);
runtimeConformance('claude', () => claudeRuntime);
const codex = new FakeCodex();
runtimeConformance('codex', () => createCodexRuntime({ connect: codex.connect }));
const opencode = new ScriptedOpenCode();
runtimeConformance('opencode', () => createOpenCodeRuntime({ connect: opencode.connect, resolve: async () => undefined }));
const copilot = new ScriptedCopilot();
runtimeConformance('copilot', () => createCopilotRuntime({ connect: copilot.connect }));
const agy = new ScriptedAgy();
runtimeConformance('antigravity', () => createAntigravityRuntime({ connect: agy.connect }));

