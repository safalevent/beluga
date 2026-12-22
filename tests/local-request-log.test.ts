import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeBinary } from '../src/agent/runtime/claude/status.js';
import { localRuntime } from '../src/agent/runtime/local.js';
import { toOpenAIRequest } from '../src/agent/runtime/openai-format.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { room } from './runtime-conformance.js';

/**
 * A local model's request log (BLG-1644): the real Claude Code, run by Beluga's local runtime, against
 * a fake Anthropic-format server on loopback that records every request. Two messages in a row in one
 * conversation: each sends exactly one model request, and the second repeats the first one's request
 * byte for byte up to the new user turn (what an endpoint's prefix cache needs). Needs Claude Code on
 * this computer: skipped without it.
 */

const bin = claudeBinary();
const saved = { ...process.env };
let root: string;
let server: http.Server;
let port: number;
const log: Array<{ readonly url: string; readonly body: Record<string, unknown> }> = [];

function sse(res: http.ServerResponse, model: string, n: number): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (type: string, data: object): boolean => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev('message_start', { message: { id: `msg_${n}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `Answer ${n}.` } });
  ev('content_block_stop', { index: 0 });
  ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } });
  ev('message_stop', {});
  res.end();
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-request-log-')));
  process.env.BELUGA_HOME = path.join(root, '.beluga');
  process.env.BELUGA_CLAUDE_HOME = path.join(root, '.claude');
  mkdirSync(path.join(root, '.claude'), { recursive: true });
  mkdirSync(path.join(root, 'project'), { recursive: true });
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const url = req.url ?? '';
      if (!url.startsWith('/v1/messages')) return void res.writeHead(404).end('{}');
      if (url.includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":10}');
      const parsed = JSON.parse(body) as Record<string, unknown>;
      log.push({ url, body: parsed });
      if (parsed.stream) return sse(res, String(parsed.model), log.length);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: `msg_${log.length}`, type: 'message', role: 'assistant', model: parsed.model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as net.AddressInfo).port;
});

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

function input(prompt: string, resume: string | undefined, onSession: (id: string) => void, extra: Partial<AgentRunInput>): AgentRunInput {
  return {
    prompt,
    requesterName: 'kay',
    viaAgent: false,
    context: [],
    scope: 'full',
    signal: new AbortController().signal,
    onEvent: () => undefined,
    onFileTouched: () => undefined,
    canUseTool: async () => true,
    place: { cwd: path.join(root, 'project'), additionalDirectories: [], autoEdit: true, onSession, ...(resume ? { resume } : {}) },
    ...extra,
  };
}

/** A request as the OpenAI translator sends it on (what a llama.cpp-style server caches), the user turns cut off from `turn` on. */
const prefixOf = (body: Record<string, unknown>): { readonly messages: unknown[]; readonly tools: unknown } => {
  const r = toOpenAIRequest(body as never) as { messages: unknown[]; tools: unknown };
  return { messages: r.messages, tools: r.tools };
};

describe.skipIf(!bin)('a local model’s requests, for real', () => {
  it('sends one model request per user message, and the second repeats the first up to the new turn', async () => {
    const target = { label: 'Lucebox · Qwen3.8 Flash Next', baseUrl: `http://127.0.0.1:${port}`, model: 'qwen3.8-flash-next' };
    const backend = localRuntime(() => target).create({ cwd: path.join(root, 'project'), autoEdit: true, additionalDirectories: [], bridge: room, executablePath: bin! });
    let session: string | undefined;
    // What Beluga adds that changes from one message to the next (the board's "its agent is working now"): a lean run leaves
    // it out, and Claude Code keeps a conversation's first instructions when it resumes it, so neither moves the prefix.
    await backend.run(input('first message', undefined, (id) => (session = id), { localTarget: target, taskBrief: '\n\nBLG-1 (agent working now)' }));
    expect(log).toHaveLength(1);
    expect(session).toBeTruthy();
    await backend.run(input('second message', session, () => undefined, { localTarget: target, taskBrief: '\n\nBLG-1 (ready to start)' }));
    expect(log.map((r) => r.url.split('?')[0])).toEqual(['/v1/messages', '/v1/messages']);

    const [a, b] = log.map((r) => prefixOf(r.body));
    expect(JSON.stringify(b!.tools)).toBe(JSON.stringify(a!.tools));
    expect(JSON.stringify(b!.messages.slice(0, a!.messages.length))).toBe(JSON.stringify(a!.messages));
    // After the shared part: the first answer, then the new message.
    expect(JSON.stringify(b!.messages.slice(a!.messages.length))).toContain('second message');
    expect(JSON.stringify(log[0]!.body.system)).toBe(JSON.stringify(log[1]!.body.system));
  }, 120_000);

  it('a second new chat, in another folder, sends the same system prompt and tools, so a prefix cache reuses them', async () => {
    const target = { label: 'Lucebox', baseUrl: `http://127.0.0.1:${port}`, model: 'qwen3.8-flash-next' };
    const from = log.length;
    for (const name of ['chat-one', 'chat-two']) {
      const cwd = path.join(root, name);
      mkdirSync(cwd, { recursive: true });
      const backend = localRuntime(() => target).create({ cwd, autoEdit: true, additionalDirectories: [], bridge: room, executablePath: bin! });
      await backend.run(input(`hello from ${name}`, undefined, () => undefined, { localTarget: target, chatLink: { owner: 'a'.repeat(32), channel: `ws:${name}` }, place: { cwd, additionalDirectories: [], autoEdit: true, onSession: () => undefined } }));
    }
    const [a, b] = log.slice(from).map((r) => toOpenAIRequest(r.body as never) as { messages: Array<{ content: unknown }>; tools: unknown });
    // As a chat template writes it: the system prompt, the tools, then the conversation.
    const shared = [JSON.stringify(a!.messages[0]), JSON.stringify(a!.tools)].join('').length;
    const text = (r: typeof a): string => [JSON.stringify(r!.messages[0]), JSON.stringify(r!.tools), JSON.stringify(r!.messages.slice(1))].join('');
    const [x, y] = [text(a), text(b)];
    let same = 0;
    while (same < x.length && x[same] === y[same]) same++;
    expect(Math.min(same, shared) / shared).toBeGreaterThan(0.8);
    // What differs is still said, with the first message.
    expect(JSON.stringify(b!.messages.slice(1))).toContain('ws:chat-two');
    expect(JSON.stringify(b!.messages.slice(1))).toContain(path.join(root, 'chat-two').replaceAll('\\', '\\\\'));
  }, 120_000);
});
