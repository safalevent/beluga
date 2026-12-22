import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A fake OpenAI-compatible model server on 127.0.0.1 (BLG-1653): GET /v1/models lists its models,
 * POST /v1/chat/completions answers with a short reply (streamed when asked). It keeps each request
 * it got, so a test can check which model a message used and what reached it (no runner key).
 */

export interface SeenRequest {
  readonly path: string;
  readonly model: string;
  readonly authorization: string | undefined;
  readonly firstSystem: string;
  readonly stream: boolean;
}

export interface FakeModelServer {
  readonly port: number;
  readonly seen: readonly SeenRequest[];
  /** Held: answers wait until it's let go (a run stays running, so others queue). */
  hold(on: boolean): void;
  close(): Promise<void>;
}

const chunk = (model: string, delta: Record<string, unknown>, finish: string | null = null): string =>
  `data: ${JSON.stringify({ id: 'fake-1', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

export async function fakeModelServer(opts: { readonly models: readonly string[]; readonly port?: number; readonly reply?: string }): Promise<FakeModelServer> {
  const seen: SeenRequest[] = [];
  let held = false;
  const waiting: Array<() => void> = [];
  const reply = opts.reply ?? 'pong from the factory model';
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: opts.models.map((id) => ({ id, object: 'model', owned_by: 'fake' })) }));
      return;
    }
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end();
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => void (raw += d));
    req.on('end', () => (held ? waiting.push(answer) : answer()));
    const answer = (): void => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        res.writeHead(400).end();
        return;
      }
      const model = typeof body.model === 'string' ? body.model : '';
      const messages = Array.isArray(body.messages) ? (body.messages as Array<{ role?: string; content?: unknown }>) : [];
      const system = messages.find((m) => m.role === 'system');
      const stream = body.stream === true;
      seen.push({ path: req.url ?? '', model, authorization: req.headers.authorization, firstSystem: typeof system?.content === 'string' ? system.content.slice(0, 2000) : '', stream });
      if (!stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'fake-1', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(chunk(model, { role: 'assistant', content: '' }));
      res.write(chunk(model, { content: reply }));
      res.write(chunk(model, {}, 'stop'));
      res.write(`data: ${JSON.stringify({ id: 'fake-1', object: 'chat.completion.chunk', model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    };
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    seen,
    hold: (on) => {
      held = on;
      if (!on) for (const go of waiting.splice(0)) go();
    },
    close: () => new Promise((r) => server.close(() => r())),
  };
}
