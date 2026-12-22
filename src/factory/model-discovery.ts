import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { ModelServer, Runner, RunsWith } from '../shared/factory.js';
import { localSpeaker } from '../shared/agent-label.js';
import { loopbackOf } from '../shared/factory-models.js';
import { LUCEBOX_PANEL_PORT, LUCE_ENGINE_PORT, type LuceModel, cloudOn, errorReason, isGatewayRefusal, isGatewayServer, luceLimits, luceModels } from '../shared/lucebox.js';
import type { LocalTarget } from '../agent/runtime/local.js';

/**
 * A factory's model servers, found by themselves (BLG-1642): on start and every few minutes the
 * factory asks its own loopback. Ollama answers /api/tags on 11434; an OpenAI-compatible server
 * (llama.cpp, vLLM, LM Studio, Lucebox) answers GET /v1/models on a common port or one an admin
 * names. A 401 or 403 makes a server 'needs a key'. Each model a server has becomes one of the
 * factory's local runners, named "<factory> · <model>" ("Lucebox · Qwen3.8 Flash Next").
 *
 * A key an admin saves is kept as a secret on the factory (the same 0600 store as projects'
 * variables, project-env.ts) and is only used here: sent to the server on loopback and given to a
 * run on the factory. It is never in a view, a runner or a log.
 *
 * On a Lucebox (BLG-1731, shared/lucebox.ts) the factory recognises the gateway by its refusal. Once
 * an admin saved its key, the Lucebox's models come from the gateway only: its engine's own port isn't
 * offered, what was picked there goes through the gateway, and it stays so while the gateway is down.
 */

export const OLLAMA_PORT = 11434;
/** Where OpenAI-compatible servers usually listen. */
export const COMMON_PORTS: readonly number[] = [8000, 8080, 8081, 1234, 5000];
/** How often the factory looks again. */
export const DISCOVERY_EVERY_MS = 3 * 60_000;
const PROBE_TIMEOUT_MS = 1500;
/** A port that took the call and stayed silent (its server is busy, or the computer is) is asked again after these. */
const AGAIN_MS: readonly number[] = [2_000, 5_000, 15_000, 30_000];
const MAX_MODELS = 50;

export type FetchLike = (url: string, init: { readonly headers: Record<string, string>; readonly signal: AbortSignal }) => Promise<{ readonly status: number; readonly headers?: { get(name: string): string | null }; json(): Promise<unknown> }>;

/** Where a key is kept: names only ever leave it (project-env.ts). */
export interface SecretStore {
  envFor(projectId: string): Readonly<Record<string, string>>;
  set(projectId: string, name: string, value: string | undefined): void;
}

type LocalRunner = Extract<Runner, { kind: 'local' }>;

/** The secret store's section for model servers' keys (not a project's id: those are never this). */
export const MODEL_KEYS = '_model-servers';
const keyName = (port: number): string => `PORT_${port}`;

const OllamaTags = z.object({ models: z.array(z.object({ name: z.string().min(1).max(200) }).passthrough()) }).passthrough();
const OpenAiModels = z.object({ data: z.array(z.object({ id: z.string().min(1).max(200) }).passthrough()) }).passthrough();

const host = '127.0.0.1';

/** What a port answered: a model server, with its models as a Lucebox's list describes them. */
interface Probe extends Omit<ModelServer, 'hasKey' | 'named' | 'panel'> {
  readonly luce?: readonly LuceModel[];
}
interface ProbeOptions {
  readonly key?: string;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
  readonly ollamaPort?: number;
}

/** Ask one port on loopback what it serves. Undefined: nothing there, or not a model server. 'silent': no answer in time. */
export async function probePort(port: number, opts: ProbeOptions = {}): Promise<Probe | 'silent' | undefined> {
  const kind = port === (opts.ollamaPort ?? OLLAMA_PORT) ? 'ollama' : 'openai';
  const url = kind === 'ollama' ? `http://${host}:${port}/api/tags` : `http://${host}:${port}/v1/models`;
  const fetcher = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? PROBE_TIMEOUT_MS);
  try {
    const res = await fetcher(url, { headers: opts.key ? { authorization: `Bearer ${opts.key}` } : {}, signal: ctl.signal });
    const server = res.headers?.get('server');
    if (res.status === 401 || res.status === 403) {
      const lucebox = kind === 'openai' && isGatewayRefusal(server, await res.json().catch(() => undefined));
      return { port, kind, models: [], needsKey: true, ...(lucebox ? { lucebox } : {}) };
    }
    if (res.status < 200 || res.status >= 300) {
      // A Lucebox where no model runs says so in place of its list; one whose GPU is busy hasn't lost its models.
      if (kind !== 'openai' || !isGatewayServer(server)) return undefined;
      if (res.status === 503) return 'silent';
      return { port, kind, models: [], needsKey: false, lucebox: true, why: errorReason(await res.json().catch(() => undefined)) ?? `Its gateway answered ${res.status}` };
    }
    const body: unknown = await res.json();
    const luce = kind === 'openai' ? luceModels(body)?.slice(0, MAX_MODELS) : undefined;
    if (luce) {
      // The gateway passes on its engine's list: the one that refuses to answer without a key is the gateway.
      const lucebox = isGatewayServer(server) || (opts.key !== undefined && (await refusesWithoutKey(url, fetcher, ctl.signal)));
      return { port, kind, models: [...new Set(luce.map((m) => m.id))], needsKey: false, luce, ...(lucebox ? { lucebox } : { engine: true }) };
    }
    const names = kind === 'ollama' ? OllamaTags.safeParse(body).data?.models.map((m) => m.name) : OpenAiModels.safeParse(body).data?.data.map((m) => m.id);
    if (!names) return undefined;
    return { port, kind, models: [...new Set(names)].slice(0, MAX_MODELS), needsKey: false };
  } catch {
    return ctl.signal.aborted ? 'silent' : undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function refusesWithoutKey(url: string, fetcher: FetchLike, signal: AbortSignal): Promise<boolean> {
  const res = await fetcher(url, { headers: {}, signal });
  return res.status === 401 && isGatewayRefusal(res.headers?.get('server'), await res.json().catch(() => undefined));
}

/** Where people start and stop a Lucebox's models: its panel, on its own port of the factory's computer. */
export function panelUrl(hostname: string = os.hostname()): string {
  return `http://${hostname.includes('.') ? hostname : `${hostname}.local`}:${LUCEBOX_PANEL_PORT}/#apps`;
}

/** The address a found server's runners run on: the bare one of Ollama and of a Lucebox's gateway (Anthropic's format), else …/v1 (OpenAI's). */
export const serverEndpoint = (s: Pick<ModelServer, 'port' | 'kind' | 'lucebox'>): string => (s.kind === 'ollama' || s.lucebox ? `http://${host}:${s.port}` : `http://${host}:${s.port}/v1`);

/** A found model's runner id: the same on every look, so a pick of it stays. */
export const foundRunnerId = (port: number, model: string): string => `found-${port}-${createHash('sha256').update(model).digest('hex').slice(0, 8)}`;

/** The runners a factory's found servers give: one per model, named "<factory> · <model>". */
export function foundRunners(servers: readonly ModelServer[], factory: string): Runner[] {
  return servers.flatMap((s) => (s.needsKey ? [] : s.models.map((model): Runner => ({ id: foundRunnerId(s.port, model), kind: 'local', endpoint: serverEndpoint(s), model, label: localSpeaker(factory, model).slice(0, 120), found: true }))));
}

const Port = z.number().int().min(1).max(65535);
/** `lucebox`: the port of the Lucebox gateway that took the saved key, so work never goes around it while it is down. */
const PortsFile = z.object({ ports: z.array(Port).max(20).catch([]), lucebox: Port.optional().catch(undefined) });
type PortsFile = z.infer<typeof PortsFile>;

const GATEWAY_DOWN = 'Its gateway doesn’t answer';
const KEY_REFUSED = 'It refuses the saved key. An admin saves the right one in this factory’s settings';

export interface ModelDiscoveryDeps {
  /** Where the factory keeps its files: the ports admins named (model-ports.json). */
  readonly dir: string;
  readonly keys: SecretStore;
  readonly fetch?: FetchLike;
  /** The common ports to look at, and Ollama's (tests: their own). */
  readonly ports?: readonly number[];
  readonly ollamaPort?: number;
  /** Where a Lucebox's engine listens (tests: their own). */
  readonly enginePort?: number;
  readonly every?: number;
  /** How long a port may take to answer, and the waits before a silent one is asked again (tests: short). */
  readonly timeoutMs?: number;
  readonly againMs?: readonly number[];
  /** Told when what was found changes. */
  readonly onChange?: () => void;
}

/** Headers a member's request never takes to the server: its own key and the hop's. */
const DROPPED = new Set(['authorization', 'x-api-key', 'host', 'connection', 'proxy-authorization']);

/**
 * A key-adding proxy on the factory's loopback for a server that needs a key (BLG-1643): each request
 * goes on to the server with the saved key, read at each request. A member's tunnel to that port
 * reaches this instead, so the key stays on the factory.
 */
function keyProxy(port: number, key: () => string | undefined): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !DROPPED.has(k.toLowerCase())));
    const k = key();
    const out = http.request({ host, port, method: req.method, path: req.url, headers: { ...headers, ...(k ? { authorization: `Bearer ${k}` } : {}) } }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    out.once('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(out);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve(server));
  });
}

export class ModelDiscovery {
  private found: readonly ModelServer[] = [];
  /** A Lucebox's models by port, as its lists describe them. */
  private luce: ReadonlyMap<number, readonly LuceModel[]> = new Map();
  private timer: NodeJS.Timeout | undefined;
  /** The early look for silent ports, and how many went without an answer. */
  private again: NodeJS.Timeout | undefined;
  private silentLooks = 0;
  private looking: Promise<readonly ModelServer[]> | undefined;
  private readonly proxies = new Map<number, Promise<http.Server>>();

  constructor(private readonly deps: ModelDiscoveryDeps) {}

  /**
   * A member's tunnel to one of the factory's runner ports (forward.ts serveMember): straight
   * to it, or through the key-adding proxy when a key is saved for it. The key never goes to the member.
   */
  memberConnect(port: number): net.Socket {
    if (!this.key(port)) return net.connect(port, host);
    let proxy = this.proxies.get(port);
    if (!proxy) {
      proxy = keyProxy(port, () => this.key(port));
      proxy.catch(() => this.proxies.delete(port));
      this.proxies.set(port, proxy);
    }
    const sock = new net.Socket();
    proxy.then(
      (server) => sock.connect((server.address() as net.AddressInfo).port, host),
      (err: unknown) => sock.destroy(err instanceof Error ? err : new Error(String(err))),
    );
    return sock;
  }

  /** Look now, and again every few minutes. */
  start(): this {
    void this.refresh();
    this.timer ??= setInterval(() => void this.refresh(), this.deps.every ?? DISCOVERY_EVERY_MS);
    this.timer.unref?.();
    return this;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.again);
    this.again = undefined;
    for (const p of this.proxies.values()) void p.then((s) => s.close(), () => undefined);
    this.proxies.clear();
  }

  /** What the last look found (never a key). */
  servers(): readonly ModelServer[] {
    return this.found;
  }

  /**
   * The model a server runs now when it isn't `model` (BLG-1729). A server with one model at a time
   * (llama.cpp, Lucebox's) answers with that one whatever a request names. One that lists several, or
   * Ollama, goes by the name itself; one not found here says nothing.
   */
  runsInstead(endpoint: string, model: string): string | undefined {
    const at = loopbackOf(endpoint);
    const server = at && this.found.find((s) => s.port === at.port && s.kind === 'openai' && !s.needsKey);
    const [only, ...more] = server?.models ?? [];
    return only !== undefined && !more.length && only !== model ? only : undefined;
  }

  runners(factory: string): Runner[] {
    const gateway = this.gateway();
    const runners = foundRunners(gateway ? this.found.filter((s) => !s.engine) : this.found, factory);
    return runners.map((r) => (r.kind === 'local' ? { ...r, ...this.onLucebox(r) } : r));
  }

  /** The Lucebox gateway work goes through: recognised, with a saved key (undefined: none, or not connected yet). */
  private gateway(): ModelServer | undefined {
    return this.found.find((s) => s.lucebox && s.hasKey);
  }

  /** What a runner on the connected Lucebox says more: it goes through the gateway, whether it runs now, and the cloud. */
  onLucebox(r: Pick<LocalRunner, 'endpoint' | 'model'>): Partial<Pick<LocalRunner, 'lucebox' | 'instead' | 'stopped' | 'cloud'>> {
    const gateway = this.gateway();
    if (!gateway || r.endpoint !== serverEndpoint(gateway)) return {};
    const models = this.luce.get(gateway.port) ?? [];
    const model = models.find((m) => m.id === r.model);
    if (model?.cloud) return { lucebox: true, cloud: 'model' };
    // Another local model named is answered by the one that runs, under its name: never sent.
    const instead = model ? undefined : models.find((m) => !m.cloud)?.id;
    if (!model) return { lucebox: true, ...(instead ? { instead } : { stopped: (gateway.why ?? 'No model runs').replace(/\.$/, '') }) };
    return { lucebox: true, ...(cloudOn(models) ? { cloud: 'openai' } : {}) };
  }

  /** Where work for an address goes: on a connected Lucebox, its engine's port and its gateway's are both the gateway. */
  through(endpoint: string): string {
    const gateway = this.gateway();
    const at = gateway && loopbackOf(endpoint);
    if (!gateway || !at) return endpoint;
    const server = this.found.find((s) => s.port === at.port);
    // Its engine is down while no model runs: nothing answers on its usual port then.
    const engine = server ? server.engine : at.port === (this.deps.enginePort ?? LUCE_ENGINE_PORT);
    return at.port === gateway.port || engine ? serverEndpoint(gateway) : endpoint;
  }

  /** A pick as it runs now: one of a model the Lucebox's engine served goes on through the gateway, with the same model. */
  routed(runsWith: RunsWith): RunsWith {
    if (runsWith.kind === 'local') {
      const endpoint = this.through(runsWith.endpoint);
      return endpoint === runsWith.endpoint ? runsWith : { ...runsWith, endpoint };
    }
    if (runsWith.kind !== 'factory') return runsWith;
    const found = /^found-(\d{1,5})-/.exec(runsWith.id);
    const gateway = found && this.gateway();
    if (!found || !gateway || this.through(`http://${host}:${found[1]}/v1`) !== serverEndpoint(gateway)) return runsWith;
    const model = gateway.models.find((m) => foundRunnerId(Number(found[1]), m) === runsWith.id);
    return model ? { kind: 'factory', id: foundRunnerId(gateway.port, model) } : runsWith;
  }

  /** What a run on the Lucebox gets besides its address and key: the model's limits, and a refusal with what runs now. */
  luceboxRun(factory: string, model: string): Pick<LocalTarget, 'context' | 'output' | 'refused'> {
    const listed = this.luce.get(this.gateway()?.port ?? 0)?.find((m) => m.id === model);
    return { ...luceLimits(listed), refused: (status, reason) => this.refusal(factory, model, status, reason) };
  }

  /** The Lucebox refused a request: when the model stopped, its reason with what runs now, and no more tries (a 4xx). */
  private async refusal(factory: string, model: string, status: number, reason: string): Promise<{ readonly status: number; readonly reason: string }> {
    // Busy (an image, or no free slot): Claude Code waits and tries again.
    if (status === 503 || (status !== 401 && status !== 403 && status < 500)) return { status, reason };
    const gateway = (await this.refresh(), this.gateway());
    if (gateway?.models.includes(model)) return { status, reason };
    const running = (this.luce.get(gateway?.port ?? 0) ?? []).filter((m) => !m.cloud).map((m) => m.id);
    const next = running.length ? `Running now: ${running.join(', ')}. Pick one in the model selector to go on.` : `No model runs on ${factory} now. Start one in the Lucebox panel, or pick another model.`;
    return { status: 400, reason: `${reason.replace(/\.$/, '')}. ${next}` };
  }

  /** Look at every port now. One look at a time: a second call shares the first. */
  refresh(): Promise<readonly ModelServer[]> {
    this.looking ??= this.look().finally(() => (this.looking = undefined));
    return this.looking;
  }

  /** The key saved for a runner's address, for a run on the factory only. */
  keyFor(endpoint: string): string | undefined {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return undefined;
    }
    if (url.hostname !== host && url.hostname !== 'localhost') return undefined;
    return this.key(Number(url.port || 80));
  }

  /** An admin names a port to look at, and maybe its key ('' removes the key). Answers what it found there. */
  async addServer(port: number, key?: string): Promise<ModelServer | undefined> {
    const named = this.named();
    if (!named.includes(port) && !this.common().includes(port)) this.writeNamed([...named, port]);
    // A Lucebox's key is checked before it's kept: from then on its models come through the gateway only.
    if (key?.trim() && this.found.some((s) => s.port === port && s.lucebox)) {
      const said = await probePort(port, { ...this.probeOptions(), key: key.trim() });
      if (said !== 'silent' && said?.needsKey) throw new Error('Lucebox refused that key, so it wasn’t saved. Copy it again from the Lucebox panel.');
    }
    if (key !== undefined) this.deps.keys.set(MODEL_KEYS, keyName(port), key.trim() || undefined);
    await this.refresh();
    return this.found.find((s) => s.port === port);
  }

  /** Forget a port an admin named, and its key. */
  async removeServer(port: number): Promise<void> {
    this.writeNamed(this.named().filter((p) => p !== port));
    if (this.portsFile().lucebox === port) this.writePorts({ lucebox: undefined });
    this.deps.keys.set(MODEL_KEYS, keyName(port), undefined);
    await this.refresh();
  }

  private key(port: number): string | undefined {
    return this.deps.keys.envFor(MODEL_KEYS)[keyName(port)] || undefined;
  }

  private common(): readonly number[] {
    return this.deps.ports ?? [this.deps.ollamaPort ?? OLLAMA_PORT, ...COMMON_PORTS];
  }

  private named(): number[] {
    return this.portsFile().ports;
  }

  private portsFile(): PortsFile {
    try {
      return PortsFile.parse(JSON.parse(readFileSync(path.join(this.deps.dir, 'model-ports.json'), 'utf8')));
    } catch {
      return { ports: [] };
    }
  }

  private writeNamed(ports: readonly number[]): void {
    this.writePorts({ ports: [...ports] });
  }

  private writePorts(change: Partial<PortsFile>): void {
    const file = path.join(this.deps.dir, 'model-ports.json');
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...this.portsFile(), ...change })}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  private probeOptions(): Omit<ProbeOptions, 'key'> {
    const { fetch, ollamaPort, timeoutMs } = this.deps;
    return { ...(fetch ? { fetch } : {}), ...(ollamaPort ? { ollamaPort } : {}), ...(timeoutMs ? { timeoutMs } : {}) };
  }

  private async look(): Promise<readonly ModelServer[]> {
    const { ports: named, lucebox: connected } = this.portsFile();
    const ports = [...new Set([...this.common(), ...named, ...(connected ? [connected] : [])])].sort((a, b) => a - b);
    let silent = false;
    const luce = new Map<number, readonly LuceModel[]>();
    const answers = await Promise.all(
      ports.map(async (port): Promise<ModelServer | undefined> => {
        const key = this.key(port);
        const s = await probePort(port, { ...(key ? { key } : {}), ...this.probeOptions() });
        const extra = { hasKey: Boolean(key), ...(named.includes(port) ? { named: true } : {}) };
        const down: ModelServer = { port, kind: 'openai', models: [], needsKey: false, lucebox: true, why: GATEWAY_DOWN, panel: panelUrl(), ...extra };
        // Busy, not gone: what it had stays (BLG-1724).
        if (s === 'silent') {
          silent = true;
          const had = this.luce.get(port);
          if (had) luce.set(port, had);
          return this.found.find((f) => f.port === port) ?? (port === connected && key ? down : undefined);
        }
        // The connected gateway is down: work waits for it, and never goes around it.
        if (!s) return port === connected && key ? down : undefined;
        const { luce: listed, ...server } = s;
        if (listed) luce.set(port, listed);
        if (!server.lucebox) return { ...server, ...extra };
        return { ...server, ...(server.needsKey && key ? { why: KEY_REFUSED } : {}), panel: panelUrl(), ...extra };
      }),
    );
    const found = answers.filter((s): s is ModelServer => s !== undefined);
    const changed = JSON.stringify([found, [...luce]]) !== JSON.stringify([this.found, [...this.luce]]);
    this.found = found;
    this.luce = luce;
    const gateway = this.gateway()?.port;
    if (gateway !== connected && (gateway || found.some((s) => s.port === connected))) this.writePorts({ lucebox: gateway });
    if (changed) this.deps.onChange?.();
    this.lookAgain(silent);
    return found;
  }

  /** While it runs, a silent port doesn't wait for the usual look, a few minutes away. */
  private lookAgain(silent: boolean): void {
    clearTimeout(this.again);
    this.again = undefined;
    this.silentLooks = silent ? this.silentLooks + 1 : 0;
    const wait = (this.deps.againMs ?? AGAIN_MS)[this.silentLooks - 1];
    if (!this.timer || wait === undefined) return;
    this.again = setTimeout(() => void this.refresh(), wait);
    this.again.unref?.();
  }
}
