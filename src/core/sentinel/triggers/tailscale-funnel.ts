import { firstWords } from './types.js';

/**
 * Webhooks through Tailscale Funnel: `https://<machine>.<tailnet>.ts.net/hook/…`, only after you
 * picked it. Tailscale turns Funnel on for a whole port, never for one path: everything served on
 * that port becomes public. So this uses only a port nothing else is served on, adds the one path
 * `/hook` there, writes down what it added, and takes away only that. It never runs `reset`.
 */

/** The ports Funnel allows. 8443 last: Beluga's external agents use it on the tailnet. */
const FUNNEL_PORTS = [443, 10_000, 8443] as const;
const MOUNT = '/hook';

export interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

/** What Beluga added to Tailscale's config, and whether it is there still. Its port is kept, so the address stays. */
export interface FunnelMark {
  readonly name: string;
  readonly port: number;
  readonly target: string;
  /** What it pointed at until `target` was there for sure: Beluga's as well. */
  readonly was?: string | undefined;
  readonly on: boolean;
}

export interface FunnelDeps {
  /** Runs the tailscale program with these arguments. */
  readonly ask: (args: readonly string[]) => Promise<Ran>;
  /** This computer's name on the tailnet; throws why there is none, in words. */
  readonly self: () => Promise<string>;
  readonly mark: () => FunnelMark | undefined;
  readonly setMark: (mark: FunnelMark | undefined) => void;
  readonly log?: (line: string) => void;
}

interface ServeConfig {
  readonly TCP?: Readonly<Record<string, unknown>>;
  readonly Web?: Readonly<Record<string, { readonly Handlers?: Readonly<Record<string, { readonly Proxy?: string }>> }>>;
  readonly AllowFunnel?: Readonly<Record<string, boolean>>;
  readonly Foreground?: Readonly<Record<string, ServeConfig>>;
}

const portOf = (hostPort: string): number => Number(hostPort.slice(hostPort.lastIndexOf(':') + 1));

/** Whether anything is on this port that isn't what Beluga added. */
function takenByOthers(config: ServeConfig, port: number, mark: FunnelMark | undefined): boolean {
  const web = Object.entries(config.Web ?? {}).filter(([hp]) => portOf(hp) === port);
  const handlers = web.flatMap(([hp, w]) => Object.entries(w.Handlers ?? {}).map(([at, h]) => ({ hp, at, proxy: h.Proxy })));
  const ours = handlers.filter((h) => isOurs(h, mark));
  if (handlers.length > ours.length) return true;
  // Without a page of ours, the port itself (raw TCP, or Funnel left on) belongs to someone else.
  const used = Object.keys(config.TCP ?? {}).some((p) => Number(p) === port) || Object.entries(config.AllowFunnel ?? {}).some(([hp, on]) => on && portOf(hp) === port);
  if (used && !ours.length) return true;
  return Object.values(config.Foreground ?? {}).some((f) => takenByOthers(f, port, undefined));
}

const isOurs = (h: { readonly hp: string; readonly at: string; readonly proxy?: string | undefined }, mark: FunnelMark | undefined): boolean => mark !== undefined && h.at === MOUNT && h.proxy !== undefined && (h.proxy === mark.target || h.proxy === mark.was) && h.hp === `${mark.name}:${mark.port}`;

function hasOurs(config: ServeConfig, mark: FunnelMark): boolean {
  const hp = `${mark.name}:${mark.port}`;
  return Object.entries(config.Web?.[hp]?.Handlers ?? {}).some(([at, h]) => isOurs({ hp, at, proxy: h.Proxy }, mark));
}

/** What a failed `tailscale funnel` means, with what to do. */
function funnelProblem(said: string): string {
  const text = said.trim();
  const link = /https:\/\/login\.tailscale\.com\/[^\s"']+/.exec(text)?.[0];
  if (link) return `Funnel isn’t allowed on your tailnet yet. Allow it at ${link}`;
  if (/access denied|permission|operator|must be root/i.test(text)) return 'Tailscale needs your say-so. Run once: sudo tailscale set --operator=$USER';
  if (/node attribute not set|not allowed for funnel/i.test(text)) return 'Funnel isn’t allowed for this computer. An admin of your tailnet allows it at https://login.tailscale.com/admin/acls';
  if (/https must be enabled|certificates/i.test(text)) return 'Turn on HTTPS certificates for your tailnet at https://login.tailscale.com/admin/dns';
  return `Tailscale didn’t open it: ${firstWords(text || 'it gave no reason')}`;
}

export class HookFunnel {
  /** One change to Tailscale's config at a time, in the order asked for. */
  private line: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FunnelDeps) {}

  /** Serve the hook path of this local port → the public address (no path). */
  open(localPort: number): Promise<string> {
    return this.next(() => this.add(localPort));
  }

  /** Take away what Beluga added, if it is still there as Beluga left it. */
  close(): Promise<void> {
    return this.next(() => this.takeAway());
  }

  /** Another way was picked: the port is forgotten too, once nothing of Beluga's is left on it. */
  leave(): Promise<void> {
    return this.next(async () => {
      await this.takeAway();
      if (!this.deps.mark()?.on) this.deps.setMark(undefined);
    });
  }

  private next<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.line.then(work, work);
    this.line = turn.catch(() => undefined);
    return turn;
  }

  private async add(localPort: number): Promise<string> {
    const name = await this.deps.self();
    const config = await this.config();
    const had = this.deps.mark();
    const mark = had?.name === name ? had : undefined;
    const port = mark ? mark.port : FUNNEL_PORTS.find((p) => !takenByOthers(config, p, undefined));
    if (port === undefined) throw new Error('Tailscale already serves something on each port Funnel can use (443, 8443 and 10000), and Beluga never changes that. Pick another way');
    if (takenByOthers(config, port, mark)) throw new Error(`Port ${port} in Tailscale serves something else now, so Beluga left it alone. Free that port, or pick Tailscale again for a new address`);
    // Left from a crash, it still points at the last local port: known as ours until it is replaced.
    const was = mark && hasOurs(config, mark) ? config.Web?.[`${name}:${port}`]?.Handlers?.[MOUNT]?.Proxy : undefined;
    const next: FunnelMark = { name, port, target: `http://127.0.0.1:${localPort}${MOUNT}`, ...(was ? { was } : {}), on: true };
    if (!this.isUp(config, next)) {
      // Written down first: a crash in between still leaves a note of what to take away.
      this.deps.setMark(next);
      const ran = await this.deps.ask(['funnel', '--bg', `--https=${port}`, `--set-path=${MOUNT}`, next.target]);
      // It also ends well when Funnel still has to be allowed: only its config says it is on.
      const after = await this.config();
      if (!this.isUp(after, next)) {
        // Never opened: another port may do next time. One that worked before keeps its address.
        if (!hasOurs(after, next)) this.deps.setMark(mark ? { ...next, on: false } : undefined);
        throw new Error(funnelProblem(`${ran.err}\n${ran.out}`));
      }
    }
    this.deps.setMark({ name, port, target: next.target, on: true });
    return `https://${name}${port === 443 ? '' : `:${port}`}`;
  }

  private isUp(config: ServeConfig, mark: FunnelMark): boolean {
    const hp = `${mark.name}:${mark.port}`;
    return config.Web?.[hp]?.Handlers?.[MOUNT]?.Proxy === mark.target && config.AllowFunnel?.[hp] === true;
  }

  private async takeAway(): Promise<void> {
    const mark = this.deps.mark();
    if (!mark?.on) return;
    if (hasOurs(await this.config(), mark)) {
      const ran = await this.deps.ask(['funnel', `--https=${mark.port}`, `--set-path=${MOUNT}`, 'off']);
      if (hasOurs(await this.config(), mark)) {
        this.deps.log?.(`sentinel: tailscale funnel off: ${firstWords(ran.err || ran.out)}`);
        return;
      }
    }
    this.deps.setMark({ ...mark, on: false });
  }

  private async config(): Promise<ServeConfig> {
    const got = await this.deps.ask(['serve', 'status', '--json']);
    if (got.code !== 0) throw new Error(funnelProblem(got.err || got.out));
    try {
      return (JSON.parse(got.out.trim() || '{}') ?? {}) as ServeConfig;
    } catch {
      throw new Error('Tailscale said something this Beluga can’t read. Is it up to date?');
    }
  }
}
