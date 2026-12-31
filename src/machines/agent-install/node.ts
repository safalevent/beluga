import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { NODE_MAJOR } from './plan.js';

/**
 * Node LTS for a computer without one, for its person only (no administrator, nothing of the system
 * changed): the official build from nodejs.org, checked against its published SHA-256, in a folder of its own.
 */

const DIST = 'https://nodejs.org/dist';

export interface NodeBuild {
  readonly version: string;
  /** Its archive on nodejs.org. */
  readonly file: string;
}

/** In nodejs.org's index.json, the newest build of each LTS line for this computer, newest line first (an older system can lack what the newest one needs). */
export function ltsBuilds(index: unknown, platform: NodeJS.Platform, arch: string, musl = false): NodeBuild[] {
  if (!Array.isArray(index) || (arch !== 'x64' && arch !== 'arm64')) return [];
  const os = platform === 'win32' ? 'win' : platform === 'darwin' ? 'darwin' : 'linux';
  const listed = os === 'win' ? `win-${arch}-zip` : os === 'darwin' ? `osx-${arch}-tar` : `linux-${arch}${musl ? '-musl' : ''}`;
  const fits = (index as ReadonlyArray<{ version?: unknown; lts?: unknown; files?: unknown }>).flatMap((v) => {
    const major = v?.lts && typeof v.version === 'string' && Array.isArray(v.files) && v.files.includes(listed) ? /^v(\d+)\.\d+\.\d+$/.exec(v.version)?.[1] : undefined;
    return major && Number(major) >= NODE_MAJOR ? [{ major, version: v.version as string }] : [];
  });
  return fits
    .filter((v, i) => fits.findIndex((o) => o.major === v.major) === i)
    .map(({ version }) => ({ version, file: `node-${version}-${os}-${arch}${musl ? '-musl' : ''}.${os === 'win' ? 'zip' : 'tar.gz'}` }));
}

/** `file`'s SHA-256 in a SHASUMS256.txt. */
export const shaOf = (sums: string, file: string): string | undefined => sums.split('\n').map((l) => l.trim().split(/\s+/)).find(([sha, name]) => name === file && /^[0-9a-f]{64}$/.test(sha ?? ''))?.[0];

export interface NodeDeps {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly signal: AbortSignal;
  readonly run: (file: string, args: readonly string[]) => Promise<{ readonly code: number; readonly out: string }>;
  readonly said: (line: string) => void;
}

/** Where Beluga puts Node, and the folder in it that goes on PATH. */
export function nodeFolder(at: Pick<NodeDeps, 'platform' | 'env' | 'home'>): { readonly dir: string; readonly bin: string } {
  if (at.platform === 'win32') {
    const dir = path.win32.join(at.env.LOCALAPPDATA ?? path.win32.join(at.home, 'AppData', 'Local'), 'Programs', 'beluga-nodejs');
    return { dir, bin: dir };
  }
  const dir = path.posix.join(at.env.XDG_DATA_HOME || path.posix.join(at.home, '.local', 'share'), 'beluga-nodejs');
  return { dir, bin: path.posix.join(dir, 'bin') };
}

const isMusl = (): boolean => process.platform === 'linux' && ['x86_64', 'aarch64'].some((a) => existsSync(`/lib/ld-musl-${a}.so.1`));

async function get(url: string, signal: AbortSignal): Promise<Response> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`nodejs.org answered ${res.status}`);
  return res;
}

/** Puts the newest Node LTS that runs here there → the folder its programs are in. */
export async function installNode(deps: NodeDeps): Promise<string> {
  const builds = ltsBuilds(await (await get(`${DIST}/index.json`, deps.signal)).json(), deps.platform, deps.arch, isMusl());
  if (!builds.length) throw new Error('nodejs.org has no Node build for this computer');
  let why = '';
  for (const build of builds) {
    const bin = await putNode(build, deps);
    const node = deps.platform === 'win32' ? path.win32.join(bin, 'node.exe') : path.posix.join(bin, 'node');
    const said = await deps.run(node, ['--version']);
    if (said.code === 0) return bin;
    why = said.out.trim().split('\n').pop() ?? '';
    deps.said(`Node.js ${build.version} doesn’t run here: ${why}`);
  }
  await rm(nodeFolder(deps).dir, { recursive: true, force: true });
  throw new Error(`Node.js doesn’t run on this computer: ${why}`);
}

/** One build, downloaded, checked and put in place. */
async function putNode(build: NodeBuild, deps: NodeDeps): Promise<string> {
  const sha = shaOf(await (await get(`${DIST}/${build.version}/SHASUMS256.txt`, deps.signal)).text(), build.file);
  if (!sha) throw new Error('nodejs.org didn’t say how to check its download');
  const { dir, bin } = nodeFolder(deps);
  await mkdir(path.dirname(dir), { recursive: true });
  // Beside where it goes, so putting it in place is a rename.
  const tmp = await mkdtemp(path.join(path.dirname(dir), '.nodejs-'));
  try {
    const archive = path.join(tmp, build.file);
    deps.said(`Downloading Node.js ${build.version} from nodejs.org`);
    await download(await get(`${DIST}/${build.version}/${build.file}`, deps.signal), archive, deps);
    if ((await hashOf(archive)) !== sha) throw new Error('The Node.js download was damaged on the way (its checksum is wrong)');
    deps.said('Unpacking Node.js');
    // Windows 10 and later have a tar that reads zip files too.
    const tar = deps.platform === 'win32' ? path.win32.join(deps.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const done = await deps.run(tar, ['-xf', archive, '-C', tmp]);
    if (done.code !== 0) throw new Error(`Node.js didn’t unpack: ${done.out.trim().split('\n').pop() ?? ''}`);
    await rm(dir, { recursive: true, force: true });
    await rename(path.join(tmp, build.file.replace(/\.(zip|tar\.gz)$/, '')), dir);
    return bin;
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function download(res: Response, to: string, deps: NodeDeps): Promise<void> {
  if (!res.body) throw new Error('nodejs.org sent nothing');
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0;
  let said = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      got += chunk.length;
      const tenth = total ? Math.floor((got / total) * 10) : 0;
      if (tenth > said) deps.said(`Node.js: ${(said = tenth) * 10}%`);
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(to), { signal: deps.signal });
}

async function hashOf(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}
