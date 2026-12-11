// Beluga's Homebrew tap (BLG-1240): beluga-labs/homebrew-beluga, which people install from with
//
//   brew install --cask beluga-labs/beluga/beluga        the Mac app (Apple silicon)
//   brew install beluga-labs/beluga/beluga-server        the `beluga` command (server install), Mac and Linux
//
// This writes the tap's cask and formula for a release, from the files already on it (GitHub keeps
// each one's SHA-256):
//
//   node scripts/homebrew-tap.mjs --tag v3.11.0-mac --out tap      write them into ./tap
//   node scripts/homebrew-tap.mjs --tag v3.11.0-mac --push         and commit them to the tap
//
// CI runs it with --push once a Mac release has its server bundles (.github/workflows/
// release-desktop.yml, job homebrew-tap; needs the HOMEBREW_TAP_TOKEN secret). Needs gh (logged in,
// or GH_TOKEN) and git.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REPO = 'beluga-labs/beluga';
export const TAP_REPO = 'beluga-labs/homebrew-beluga';
export const CASK_FILE = 'Casks/beluga.rb';
export const FORMULA_FILE = 'Formula/beluga-server.rb';
/** The server bundles the formula installs, by Homebrew's platform blocks. */
export const SERVER_TARGETS = [
  { os: 'darwin', arch: 'arm64', brewOs: 'on_macos', brewArch: 'on_arm' },
  { os: 'darwin', arch: 'x64', brewOs: 'on_macos', brewArch: 'on_intel' },
  { os: 'linux', arch: 'arm64', brewOs: 'on_linux', brewArch: 'on_arm' },
  { os: 'linux', arch: 'x64', brewOs: 'on_linux', brewArch: 'on_intel' },
];

const HOMEPAGE = `https://github.com/${REPO}`;

/** "v3.11.0-mac" → "3.11.0"; throws for a tag that isn't an app release. */
export function versionOfTag(tag) {
  const m = /^v(\d+\.\d+\.\d+)-mac$/.exec(String(tag ?? ''));
  if (!m) throw new Error(`Not a Mac release tag (v<version>-mac): ${tag}`);
  return m[1];
}

export const dmgName = (version) => `Beluga_${version}_aarch64.dmg`;
export const serverName = (os, arch) => `beluga-server-${os}-${arch}.tar.gz`;
const download = (name) => `${HOMEPAGE}/releases/download/v#{version}-mac/${name}`;

/** The SHA-256 of each named file on a release, from GitHub's `digest` ("sha256:<hex>"). */
export function digestsOf(assets) {
  const out = {};
  for (const a of assets ?? []) {
    const m = /^sha256:([0-9a-f]{64})$/.exec(a?.digest ?? '');
    if (m) out[a.name] = m[1];
  }
  return out;
}

function need(digests, name) {
  const sha = digests[name];
  if (!sha) throw new Error(`The release has no ${name} (or GitHub has no SHA-256 for it yet): wait for its build, then run this again.`);
  return sha;
}

/** Casks/beluga.rb: the Mac app, which then updates itself. */
export function caskRb(version, digests) {
  return `cask "beluga" do
  version "${version}"
  sha256 "${need(digests, dmgName(version))}"

  url "${download('Beluga_#{version}_aarch64.dmg')}"
  name "Beluga"
  desc "Run Claude Code across your projects, one worktree per task"
  homepage "${HOMEPAGE}"

  livecheck do
    url :url
    regex(/^v?(\\d+(?:\\.\\d+)+)-mac$/i)
    strategy :github_latest
  end

  # The app updates itself (Settings › Updates); \`brew upgrade --greedy\` also does.
  auto_updates true
  depends_on arch: :arm64
  depends_on macos: :monterey

  app "Beluga.app"

  zap trash: [
    "~/.beluga",
    "~/Library/Application Support/io.github.kayraucklnc.beluga",
    "~/Library/Caches/io.github.kayraucklnc.beluga",
    "~/Library/Preferences/io.github.kayraucklnc.beluga.plist",
    "~/Library/Saved Application State/io.github.kayraucklnc.beluga.savedState",
    "~/Library/WebKit/io.github.kayraucklnc.beluga",
  ]

  caveats <<~EOS
    Beluga isn't notarized by Apple yet, so macOS stops its first launch.
    Open it once, then go to System Settings › Privacy & Security and click Open Anyway.
  EOS
end
`;
}

/** Formula/beluga-server.rb: the `beluga` command, with the Node it runs on. */
export function formulaRb(version, digests) {
  const blocks = ['on_macos', 'on_linux'].map((brewOs) => {
    const arches = SERVER_TARGETS.filter((t) => t.brewOs === brewOs).map(
      (t) => `    ${t.brewArch} do
      url "${download(serverName(t.os, t.arch))}"
      sha256 "${need(digests, serverName(t.os, t.arch))}"
    end`,
    );
    return `  ${brewOs} do\n${arches.join('\n')}\n  end`;
  });
  return `class BelugaServer < Formula
  desc "Run Claude Code across your projects, from your phone (the beluga command)"
  homepage "${HOMEPAGE}"
  version "${version}"
  license "MIT"

  livecheck do
    url :stable
    regex(/^v?(\\d+(?:\\.\\d+)+)-mac$/i)
    strategy :github_latest
  end

${blocks.join('\n\n')}

  def install
    # The bundle carries its own Node and modules: keep it whole, put its launcher on PATH.
    libexec.install Dir["*"]
    bin.install_symlink libexec/"bin/beluga"
  end

  def caveats
    <<~EOS
      Next: \`beluga setup\` (Claude sign-in, a project, your phone), or \`beluga up\` to just start it.
      Update with \`brew upgrade beluga-server\` (\`beluga update\` runs it for you).
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/beluga version")
  end
end
`;
}

function args(argv) {
  const out = { flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--tag', '--out'].includes(a)) out[a.slice(2)] = argv[++i];
    else if (a.startsWith('--')) out.flags.add(a.slice(2));
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

const read = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }).toString().trim();

/** Write the cask and formula into a tap's folder. */
export function writeTap(dir, version, digests) {
  const files = { [CASK_FILE]: caskRb(version, digests), [FORMULA_FILE]: formulaRb(version, digests) };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return Object.keys(files);
}

function push(version, digests) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-tap-'));
  try {
    // gh's credentials (GH_TOKEN in CI) for git, so the push needs no other setup.
    execFileSync('gh', ['repo', 'clone', TAP_REPO, dir, '--', '--depth', '1'], { stdio: 'inherit' });
    read('gh', ['auth', 'setup-git']);
    const files = writeTap(dir, version, digests);
    if (!read('git', ['status', '--porcelain'], { cwd: dir })) return console.log(`${TAP_REPO} already has Beluga ${version}.`);
    const who = ['-c', 'user.name=beluga-release', '-c', 'user.email=beluga-release@users.noreply.github.com'];
    read('git', [...who, 'add', ...files], { cwd: dir });
    read('git', [...who, 'commit', '-m', `beluga ${version}`], { cwd: dir });
    execFileSync('git', ['push', 'origin', 'HEAD'], { cwd: dir, stdio: 'inherit' });
    console.log(`${TAP_REPO} is on Beluga ${version}.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const opts = args(process.argv.slice(2));
  const version = versionOfTag(opts.tag);
  const release = JSON.parse(read('gh', ['api', `repos/${REPO}/releases/tags/${opts.tag}`]));
  const digests = digestsOf(release.assets);
  if (opts.out) console.log(`Wrote ${writeTap(opts.out, version, digests).join(', ')} in ${opts.out}`);
  if (opts.flags.has('push')) push(version, digests);
  if (!opts.out && !opts.flags.has('push')) process.stdout.write(`${caskRb(version, digests)}\n${formulaRb(version, digests)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (err) {
    console.error(`homebrew-tap: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
