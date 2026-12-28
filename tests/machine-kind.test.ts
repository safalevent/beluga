import { describe, expect, it } from 'vitest';
import { type KindReaders, detectKind } from '../src/machines/kind.js';

/** What kind of computer it is (BLG-782), from values recorded on real machines. */

type Files = Record<string, string>;

function readers(platform: NodeJS.Platform, files: Files = {}, sysctl: Record<string, string> = {}, fetch?: KindReaders['fetch']): KindReaders {
  return {
    platform,
    read: async (f) => files[f]?.trim() || undefined,
    exists: async (f) => f in files,
    sysctl: async (n) => sysctl[n],
    ...(fetch ? { fetch } : {}),
  };
}

const dmi = (vendor: string, product: string, extra: { board?: string; chassis?: string } = {}): Files => ({
  '/sys/class/dmi/id/sys_vendor': `${vendor}\n`,
  '/sys/class/dmi/id/product_name': `${product}\n`,
  ...(extra.board ? { '/sys/class/dmi/id/board_asset_tag': `${extra.board}\n` } : {}),
  ...(extra.chassis ? { '/sys/class/dmi/id/chassis_asset_tag': `${extra.chassis}\n` } : {}),
});

/** A metadata service that answers as `cloud` does (checking its header), after `delayMs`. */
function metadata(answers: Record<string, { body: string; header?: [string, string]; method?: string }>, delayMs = 0): { fetch: NonNullable<KindReaders['fetch']>; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fetch: (url, init) =>
      new Promise((resolve, reject) => {
        asked.push(`${init.method ?? 'GET'} ${url}`);
        const timer = setTimeout(() => {
          const a = answers[url];
          const ok = Boolean(a) && (!a!.header || init.headers[a!.header[0]] === a!.header[1]) && (!a!.method || a!.method === (init.method ?? 'GET'));
          resolve({ ok, text: async () => (ok ? a!.body : '') });
        }, delayMs);
        init.signal.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('aborted'))), { once: true });
      }),
  };
}

describe('the cloud’s region, from its metadata', () => {
  it('AWS asks for an IMDSv2 token first, then the region with it', async () => {
    const m = metadata({
      'http://169.254.169.254/latest/api/token': { body: 'TOKEN', header: ['X-aws-ec2-metadata-token-ttl-seconds', '60'], method: 'PUT' },
      'http://169.254.169.254/latest/meta-data/placement/region': { body: 'eu-west-1', header: ['X-aws-ec2-metadata-token', 'TOKEN'] },
    });
    expect(await detectKind(readers('linux', dmi('Amazon EC2', 'm6i.large'), {}, m.fetch))).toEqual({ kind: 'aws', region: 'eu-west-1' });
    expect(m.asked).toEqual(['PUT http://169.254.169.254/latest/api/token', 'GET http://169.254.169.254/latest/meta-data/placement/region']);
  });

  it('is never required: no metadata at all, or a refusal, or nonsense, still says the kind', async () => {
    expect(await detectKind(readers('linux', dmi('Google', 'Google Compute Engine')))).toEqual({ kind: 'gcp' });
    expect(await detectKind(readers('linux', dmi('Google', 'Google Compute Engine'), {}, metadata({}).fetch))).toEqual({ kind: 'gcp' });
    const odd = metadata({ 'http://169.254.169.254/metadata/v1/region': { body: '<html>captive portal</html>' } });
    expect(await detectKind(readers('linux', dmi('DigitalOcean', 'Droplet'), {}, odd.fetch))).toEqual({ kind: 'digitalocean' });
  });

  it('asks nothing of the network for a computer that isn’t a cloud server', async () => {
    const m = metadata({});
    expect(await detectKind(readers('linux', {}, {}, m.fetch))).toEqual({ kind: 'linux' });
    expect(await detectKind(readers('darwin', {}, { 'hw.model': 'Mac14,3' }, m.fetch))).toEqual({ kind: 'mac-mini' });
    expect(m.asked).toEqual([]);
  });
});
