import { z } from 'zod';
import { BELUGA_REPO } from '../core/github-stars.js';

/**
 * The latest Beluga release on GitHub, for a factory's updates: an update starts only when there is
 * one newer than what runs, with this computer's server file in it already (a release's files come
 * one after another). One unauthenticated request to GitHub's public API; nothing about you is sent.
 */

const TIMEOUT_MS = 10_000;
const Release = z.object({ tag_name: z.string().max(100), draft: z.boolean().optional(), prerelease: z.boolean().optional(), assets: z.array(z.object({ name: z.string() })) });

type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/** The release a version or a tag is of: `0.6.2+mac.3.15.0` and `v3.15.0-mac` are both 3.15.0. */
export function releaseOf(version: string): string | undefined {
  return /^(?:.*\+mac\.|v)?(\d+\.\d+\.\d+)(?:-mac)?$/.exec(version)?.[1];
}

/** Whether release `a` is newer than `b` (both as releaseOf gives them). */
export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at]! > y[at]!;
}

/** The latest release that has everything to install here (3.15.0); undefined: GitHub didn't say, or its files aren't all there yet. */
export async function latestRelease(platform: string = process.platform, arch: string = process.arch, fetcher: Fetch = fetch): Promise<string | undefined> {
  try {
    const res = await fetcher(`https://api.github.com/repos/${BELUGA_REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Beluga' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return undefined;
    const parsed = Release.safeParse(await res.json());
    if (!parsed.success || parsed.data.draft || parsed.data.prerelease) return undefined;
    const names = parsed.data.assets.map((a) => a.name);
    return ['install.sh', `beluga-server-${platform}-${arch}.tar.gz`].every((n) => names.includes(n)) ? releaseOf(parsed.data.tag_name) : undefined;
  } catch {
    return undefined;
  }
}
