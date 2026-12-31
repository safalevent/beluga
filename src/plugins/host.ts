import { randomBytes } from 'node:crypto';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostName, isLoopbackAddress } from '../daemon/web.js';
import { FRAME_ANCESTORS } from '../preview/server.js';
import { readPluginFile } from './files.js';
import { PAGE_CSS, PAGE_SCRIPT } from './page-script.js';

/**
 * Where plugins' pages load from: a loopback server that serves nothing but the files of the plugins
 * that are on, each under a name nobody can guess (`/<key>/<rev>/ui/page.html`). The window draws a
 * page in a sandboxed frame with an origin of its own, so it reaches neither the window, nor the
 * daemon's token, nor another plugin's pages. Its policy lets it load its own files and the
 * addresses its manifest names.
 */

const HOST = '127.0.0.1';

export interface Served {
  readonly dir: string;
  /** Origins its pages may reach (manifest `network`). */
  readonly network: readonly string[];
  /** It runs programs: its pages may frame and call them. */
  readonly programs: boolean;
}

/** The policy of one plugin's pages. `own`: the address of its files, ending with "/". */
export function pageCsp(own: string, served: Pick<Served, 'network' | 'programs'>): string {
  const local = served.programs ? ['http://127.0.0.1:*', 'http://localhost:*'] : [];
  const https = served.network.filter((n) => n.startsWith('https:'));
  const list = (...sources: readonly string[]): string => sources.join(' ');
  return [
    "default-src 'none'",
    `script-src ${list(own, "'unsafe-inline'", "'wasm-unsafe-eval'", 'blob:')}`,
    `style-src ${list(own, "'unsafe-inline'")}`,
    `img-src ${list(own, 'data:', 'blob:', ...https, ...local)}`,
    `font-src ${list(own, 'data:')}`,
    `media-src ${list(own, 'data:', 'blob:', ...https, ...local)}`,
    `connect-src ${list(own, ...served.network, ...local)}`,
    `worker-src ${list(own, 'blob:')}`,
    `frame-src ${local.length ? list(...local) : "'none'"}`,
    "base-uri 'none'",
    "form-action 'none'",
    // Peer connections don't count as connect-src (where a browser knows this rule; page-script.ts takes them away too).
    "webrtc 'block'",
    `frame-ancestors ${FRAME_ANCESTORS}`,
  ].join('; ');
}

/** Beluga's script and base styles, before anything of the page's own. */
export function withBeluga(html: string, own: string): string {
  const tags = `<link rel="stylesheet" href="${own}beluga.css"><script src="${own}beluga.js"></script>`;
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + tags + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype ? doctype[0] + tags + html.slice(doctype[0].length) : `<!doctype html>${tags}${html}`;
}

export class PluginHost {
  private server?: Server;
  private starting?: Promise<number>;
  private port?: number;
  private readonly served = new Map<string, Served>();

  /** Serve a plugin's folder → its key. */
  add(served: Served): string {
    const key = randomBytes(16).toString('hex');
    this.served.set(key, served);
    return key;
  }

  remove(key: string): void {
    this.served.delete(key);
  }

  /** Listening, before the first address is asked for. */
  async open(): Promise<void> {
    if (!this.port) await (this.starting ??= this.listen().finally(() => (this.starting = undefined)));
  }

  /** The address of a plugin's files, ending with "/". */
  base(key: string, rev: number): string {
    if (!this.port) throw new Error('The plugins’ server is not open');
    return `http://${HOST}:${this.port}/${key}/${rev}/`;
  }

  close(): void {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = undefined;
    this.port = undefined;
    this.served.clear();
  }

  private listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => this.request(req, res));
      server.on('clientError', (_err, socket) => socket.destroy());
      server.once('error', reject);
      server.listen(0, HOST, () => {
        this.server = server;
        this.port = (server.address() as AddressInfo).port;
        // Never what keeps the daemon running.
        server.unref();
        resolve(this.port);
      });
    });
  }

  private request(req: IncomingMessage, res: ServerResponse): void {
    const send = (status: number, type: string, body: string | Buffer, csp = "default-src 'none'"): void => {
      // Its pages have an origin of their own, so they load its files as another site would: the key in the address is what lets them.
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'access-control-allow-origin': '*', 'content-security-policy': csp });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'GET only');
    const host = hostName(req.headers.host);
    if (host !== HOST || !isLoopbackAddress(req.socket.remoteAddress)) return send(421, 'text/plain', 'Not here');
    const m = /^\/([0-9a-f]{32})\/(\d{1,9})\/([^?#]+)/.exec(req.url ?? '/');
    const served = m ? this.served.get(m[1]!) : undefined;
    if (!m || !served) return send(404, 'text/plain', 'This plugin is off');
    let rel: string;
    try {
      rel = decodeURIComponent(m[3]!);
    } catch {
      return send(400, 'text/plain', 'Not a path');
    }
    if (rel.endsWith('/beluga.js') || rel === 'beluga.js') return send(200, 'text/javascript; charset=utf-8', PAGE_SCRIPT);
    if (rel === 'beluga.css') return send(200, 'text/css; charset=utf-8', PAGE_CSS);
    const file = readPluginFile(served.dir, rel);
    if (!file) return send(404, 'text/plain', `${rel} isn't in the plugin's folder`);
    const own = `http://${HOST}:${this.port}/${m[1]}/${m[2]}/`;
    if (file.type.startsWith('text/html')) return send(200, file.type, withBeluga(file.body.toString('utf8'), own), pageCsp(own, served));
    send(200, file.type, file.body);
  }
}
