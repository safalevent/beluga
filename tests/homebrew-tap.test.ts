import { describe, expect, it } from 'vitest';

/** The Homebrew tap's cask and formula (scripts/homebrew-tap.mjs): what it writes, not what it pushes. */

type Digests = Record<string, string>;
interface TapScript {
  versionOfTag(tag: string): string;
  digestsOf(assets: readonly { name: string; digest?: string | null }[]): Digests;
  caskRb(version: string, digests: Digests): string;
  formulaRb(version: string, digests: Digests): string;
  writeTap(dir: string, version: string, digests: Digests): string[];
}

const script = (): Promise<TapScript> => import('../scripts/homebrew-tap.mjs' as string) as Promise<TapScript>;
const sha = (c: string): string => c.repeat(64);
const ALL: Digests = {
  'Beluga_3.12.0_aarch64.dmg': sha('a'),
  'beluga-server-darwin-arm64.tar.gz': sha('b'),
  'beluga-server-darwin-x64.tar.gz': sha('c'),
  'beluga-server-linux-arm64.tar.gz': sha('d'),
  'beluga-server-linux-x64.tar.gz': sha('e'),
};

describe('homebrew-tap', () => {
  it('only takes the Mac app’s release tags', async () => {
    const { versionOfTag } = await script();
    expect(versionOfTag('v3.12.0-mac')).toBe('3.12.0');
    expect(() => versionOfTag('v3.12.0')).toThrow(/Mac release tag/);
  });

  it('reads each file’s SHA-256 from GitHub, skipping files it has none for yet', async () => {
    const { digestsOf } = await script();
    expect(digestsOf([{ name: 'a.dmg', digest: `sha256:${sha('f')}` }, { name: 'b.tar.gz', digest: null }, { name: 'c', digest: 'md5:00' }])).toEqual({ 'a.dmg': sha('f') });
  });

  it('stops when a file isn’t on the release yet, instead of writing a cask that can’t download', async () => {
    const { caskRb, formulaRb } = await script();
    expect(() => caskRb('3.12.0', {})).toThrow(/Beluga_3\.12\.0_aarch64\.dmg/);
    const { ['beluga-server-linux-x64.tar.gz']: _gone, ...rest } = ALL;
    expect(() => formulaRb('3.12.0', rest)).toThrow(/beluga-server-linux-x64/);
  });
});
