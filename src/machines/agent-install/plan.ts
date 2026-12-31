import { winget } from '../setup-model.js';

/**
 * How each agent's CLI gets onto a computer that may have nothing (no Node, no bash on Windows, no
 * administrator): the ways to try, in order. Its maker's own installer first (none needs Node), then npm,
 * for which Beluga puts Node there itself when it's missing. Every command and address here is fixed:
 * nothing a person, a page or a model says ever becomes part of one.
 */

export type InstallCommand = { readonly file: string; readonly args: readonly string[]; readonly env?: Readonly<Record<string, string>> };

export type InstallWay =
  | { readonly kind: 'command'; readonly words: string; readonly command: InstallCommand }
  | { readonly kind: 'winget'; readonly words: string; readonly args: readonly string[] }
  | { readonly kind: 'npm'; readonly words: string; readonly packages: readonly string[] };

/** The oldest Node the agents' npm packages take (Copilot's: 22). */
export const NODE_MAJOR = 22;

export interface InstallPlace {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Said by a script below when a Mac or Linux has neither curl nor wget. */
export const NO_FETCH = 'BELUGA_NO_FETCH';
/** Said when an installer needs bash and there is none (Alpine). */
export const NO_BASH = 'BELUGA_NO_BASH';

export const powershell = (env: InstallPlace['env']): string => `${env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

/**
 * A maker's PowerShell installer. Windows PowerShell is on every PC. Downloaded first, so a page that didn't
 * answer stops here; then run as its maker says (irm | iex), which no script policy stops. TLS 1.2 is asked
 * for, as an older PC's PowerShell doesn't use it by itself; no progress bar, which slows its downloads.
 */
function ps(url: string, env: InstallPlace['env'], more: Readonly<Record<string, string>> = {}): InstallCommand {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}',
    '[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12',
    `$belugaScript = Invoke-RestMethod -UseBasicParsing -Uri '${url}'`,
    "$ErrorActionPreference = 'Continue'",
    'Invoke-Expression $belugaScript',
  ].join('; ');
  return { file: powershell(env), args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], env: more };
}

/** A maker's shell installer, downloaded whole before it runs: a `curl | sh` whose download fails ends well. */
function sh(url: string, shell: 'sh' | 'bash', args = '', more: Readonly<Record<string, string>> = {}): InstallCommand {
  const script = [
    ...(shell === 'bash' ? [`command -v bash >/dev/null 2>&1 || { echo ${NO_BASH}; exit 1; }`] : []),
    't=$(mktemp) || exit 1',
    "trap 'rm -f \"$t\"' EXIT",
    `if command -v curl >/dev/null 2>&1; then curl -fsSL '${url}' -o "$t" || exit 1`,
    `elif command -v wget >/dev/null 2>&1; then wget -qO "$t" '${url}' || exit 1`,
    `else echo ${NO_FETCH}; exit 1; fi`,
    `${shell} "$t"${args ? ` ${args}` : ''}`,
  ].join('\n');
  return { file: '/bin/sh', args: ['-c', script], env: more };
}

interface Maker {
  readonly by: string;
  /** Windows: its PowerShell installer, or its winget id. */
  readonly ps?: string;
  readonly winget?: string;
  readonly sh?: readonly [url: string, shell: 'sh' | 'bash', args?: string];
  readonly env?: Readonly<Record<string, string>>;
  readonly npm?: readonly string[];
}

const MAKERS: Readonly<Record<string, Maker>> = {
  // Its installer asks a few questions: this takes each one's usual answer.
  codex: { by: 'OpenAI’s installer', ps: 'https://chatgpt.com/codex/install.ps1', sh: ['https://chatgpt.com/codex/install.sh', 'sh'], env: { CODEX_NON_INTERACTIVE: '1' }, npm: ['@openai/codex'] },
  opencode: { by: 'OpenCode’s installer', winget: 'Anomaly.OpenCode', sh: ['https://opencode.ai/install', 'bash'], npm: ['opencode-ai'] },
  copilot: { by: 'GitHub’s installer', winget: 'GitHub.Copilot', sh: ['https://gh.io/copilot-install', 'bash'], npm: ['@github/copilot'] },
  antigravity: { by: 'Google’s installer', ps: 'https://antigravity.google/cli/install.ps1', sh: ['https://antigravity.google/cli/install.sh', 'bash'] },
  cursor: { by: 'Cursor’s installer', ps: 'https://cursor.com/install?win32=true', sh: ['https://cursor.com/install', 'bash'] },
  // --force: with an older one there it asks, and nobody is there to answer.
  kiro: { by: 'Kiro’s installer', ps: 'https://cli.kiro.dev/install.ps1', sh: ['https://cli.kiro.dev/install', 'bash', '--force'] },
};

const NPM_INSTALL = /^npm i -g ((?:@[\w.-]+\/)?[\w.-]+(?: (?:@[\w.-]+\/)?[\w.-]+)*)$/;

/** The packages of an `npm i -g a b` from Beluga's own list of agents. */
export const npmPackages = (command: string | undefined): readonly string[] | undefined => NPM_INSTALL.exec(command ?? '')?.[1]?.split(' ');

/** The ways to install `id` here, best first; none: Beluga can't by itself. `listed`: the command its own list of agents has for it. */
export function installWays(id: string, at: InstallPlace, listed?: string): readonly InstallWay[] {
  const maker: Maker = Object.hasOwn(MAKERS, id) ? MAKERS[id]! : { by: '', ...(npmPackages(listed) ? { npm: npmPackages(listed)! } : {}) };
  const windows = at.platform === 'win32';
  return [
    ...(windows && maker.ps ? [{ kind: 'command' as const, words: maker.by, command: ps(maker.ps, at.env, maker.env) }] : []),
    ...(windows && maker.winget ? [{ kind: 'winget' as const, words: 'winget', args: winget(maker.winget).args }] : []),
    ...(!windows && maker.sh ? [{ kind: 'command' as const, words: maker.by, command: sh(maker.sh[0], maker.sh[1], maker.sh[2], maker.env) }] : []),
    ...(maker.npm ? [{ kind: 'npm' as const, words: 'npm', packages: maker.npm }] : []),
  ];
}

const OFFLINE = /could not resolve|couldn.t resolve|network is unreachable|no internet|remote name could not be resolved|unable to connect to the remote server|failed to connect|ENOTFOUND|EAI_AGAIN|ENETUNREACH|0x80072ee7|0x80072efd|fetch failed/i;

/** The download never reached the internet: no other way would either. */
export const isOffline = (output: string): boolean => OFFLINE.test(output);

/** Why a way failed, in plain words. */
export function installProblem(words: string, output: string): string {
  if (isOffline(output)) return 'The download didn’t reach the internet. Check your connection (or your proxy), then try again.';
  if (output.includes(NO_FETCH)) return 'This needs curl. Install it with your package manager (for example: sudo apt install curl), then try again.';
  if (output.includes(NO_BASH)) return 'This needs bash. Install it with your package manager (for example: sudo apk add bash), then try again.';
  if (/ENOSPC|no space left|not enough (?:disk )?space|0x80070070/i.test(output)) return 'The disk is full. Make some room, then try again.';
  if (/SSL|TLS|certificate|CERT_/i.test(output)) return 'The secure connection failed. A company network or an antivirus may be in the way.';
  if (/administrator|elevat|access is denied|0x80070005|EACCES|EPERM|permission denied/i.test(output)) return `${cap(words)} wasn’t allowed to write there. It may need an administrator, or an antivirus may have stopped it.`;
  const last = output.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  return `${cap(words)} didn’t finish${last ? `: ${last.slice(0, 200)}` : '.'}`;
}

/** At a sentence's start: "The install"; npm and winget keep their own spelling. */
const cap = (words: string): string => (words === 'npm' || words === 'winget' ? words : words.charAt(0).toUpperCase() + words.slice(1));
