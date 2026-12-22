import { encodeImage } from '../../image/shrink.js';
import { LOCAL_RUNTIME, openaiUrl, parseLocalAgentModel } from '../../shared/local-endpoints.js';
import type { LocalTarget } from './local.js';

/**
 * Whether a run's model reads the pictures a tool returns (BLG-1718). A text-only model's server may
 * refuse the whole conversation once a picture is in it, so "not known" is no.
 *
 * Claude's and Codex's own models do. A local model on Claude Code is asked about: Ollama and
 * llama.cpp say it themselves; any other server gets one tiny picture and either takes it or not.
 * Codex and OpenCode on a local model, and agents whose models may be anybody's, count as no.
 */

export interface RunModel {
  readonly runtime: string;
  readonly model?: string;
  /** The endpoint, when it runs on a local model. */
  readonly target?: LocalTarget;
}

const SAYS_MS = 2_500;
/** A server may load the model first. */
const TRY_MS = 30_000;
/** The same address may serve another model later. */
const KEEP_MS = 10 * 60_000;
const OWN_MODELS_READ: ReadonlySet<string> = new Set(['claude', 'codex']);

interface Known {
  readonly at: number;
  readonly answer: Promise<boolean | undefined>;
}

export class PictureReaders {
  private known: ReadonlyMap<string, Known> = new Map();

  constructor(private readonly deps: { readonly fetch?: typeof fetch; readonly now?: () => number } = {}) {}

  async reads(run: RunModel): Promise<boolean> {
    if (run.runtime !== LOCAL_RUNTIME) return OWN_MODELS_READ.has(run.runtime) && !run.target && !parseLocalAgentModel(run.model);
    return run.target ? ((await this.ofEndpoint(run.target)) ?? false) : false;
  }

  /** Undefined: it didn't say (busy, away), so it is asked again the next time. */
  private ofEndpoint(t: LocalTarget): Promise<boolean | undefined> {
    const key = `${t.baseUrl} ${t.format ?? ''} ${t.model}`;
    const now = (this.deps.now ?? Date.now)();
    const had = this.known.get(key);
    if (had && now - had.at < KEEP_MS) return had.answer;
    const entry: Known = { at: now, answer: this.says(t).then((said) => said ?? this.takesOne(t)) };
    this.known = new Map([...this.known].filter(([, k]) => now - k.at < KEEP_MS)).set(key, entry);
    void entry.answer.then((answer) => {
      if (answer === undefined && this.known.get(key) === entry) this.known = new Map([...this.known].filter(([k]) => k !== key));
    });
    return entry.answer;
  }

  /** Its server's own word: Ollama's capabilities, llama.cpp's modalities. */
  private async says(t: LocalTarget): Promise<boolean | undefined> {
    const root = t.baseUrl.replace(/\/+$/, '').replace(/\/v\d+[a-z]*$/i, '');
    const [ollama, llama] = await Promise.all([
      this.ask(t, `${root}/api/show`, SAYS_MS, { model: t.model }),
      this.ask(t, `${root}/props?model=${encodeURIComponent(t.model)}`, SAYS_MS),
    ]);
    const can = (ollama?.body as { capabilities?: unknown } | undefined)?.capabilities;
    if (Array.isArray(can)) return can.includes('vision');
    const vision = (llama?.body as { modalities?: { vision?: unknown } } | undefined)?.modalities?.vision;
    return typeof vision === 'boolean' ? vision : undefined;
  }

  /** One tiny picture, sent the way the run would send it (openai-format.ts, or Claude Code itself). */
  private async takesOne(t: LocalTarget): Promise<boolean | undefined> {
    const data = encodeImage({ width: 64, height: 64, data: new Uint8Array(64 * 64 * 4).fill(255) }, 'png').toString('base64');
    const res =
      t.format === 'openai'
        ? await this.ask(t, openaiUrl(t.baseUrl, 'chat/completions'), TRY_MS, { model: t.model, max_tokens: 1, messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } }] }] })
        : await this.ask(t, `${t.baseUrl.replace(/\/+$/, '')}/v1/messages`, TRY_MS, {
            model: t.model,
            max_tokens: 1,
            tools: [{ name: 'look', description: 'Take a picture', input_schema: { type: 'object', properties: {} } }],
            messages: [
              { role: 'user', content: 'Look' },
              { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'look', input: {} }] },
              { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }] },
            ],
          });
    if (!res || res.status === 429 || res.status === 503) return undefined;
    return res.status >= 200 && res.status < 300;
  }

  /** `body` given: a POST. Undefined: no answer. */
  private async ask(t: LocalTarget, url: string, ms: number, body?: unknown): Promise<{ readonly status: number; readonly body?: unknown } | undefined> {
    try {
      const res = await (this.deps.fetch ?? fetch)(url, {
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(t.key ? { 'x-api-key': t.key, authorization: `Bearer ${t.key}` } : {}) },
        signal: AbortSignal.timeout(ms),
      });
      const said: unknown = await res.json().catch(() => undefined);
      return { status: res.status, ...(res.ok ? { body: said } : {}) };
    } catch {
      return undefined;
    }
  }
}
