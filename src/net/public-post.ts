import { Resolver } from 'node:dns/promises';
import https from 'node:https';
import type { LookupFunction } from 'node:net';

/**
 * A post to one of our public addresses as someone on the internet would send it: the name is asked
 * from public DNS. On a tailnet the computer's own ts.net name means its private address, so an
 * ordinary request would say an address works that nobody outside reaches.
 */

const PUBLIC_DNS = ['1.1.1.1', '8.8.8.8'];
const TIMEOUT_MS = 8_000;
const MOST = 1024;

export async function postFromOutside(url: string): Promise<string> {
  const { hostname } = new URL(url);
  const resolver = new Resolver({ timeout: 3_000, tries: 1 });
  resolver.setServers(PUBLIC_DNS);
  const [address] = await resolver.resolve4(hostname);
  if (!address) throw new Error(`${hostname} has no public address yet`);
  const lookup: LookupFunction = (_name, opts, done) => (opts.all ? done(null, [{ address, family: 4 }]) : done(null, address, 4));
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'POST', lookup, agent: false, signal: AbortSignal.timeout(TIMEOUT_MS) }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        text += c;
        if (text.length > MOST) req.destroy(new Error('too long an answer'));
      });
      res.on('end', () => resolve(text));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}
