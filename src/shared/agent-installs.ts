import { COMPUTER, type ComputerKind } from './assistant.js';

/**
 * The command that installs an agent's CLI (or gh), per system: what the screens show to copy and what
 * Install runs. Each is its maker's own. Windows' work in PowerShell and in Command Prompt alike, and
 * need neither bash nor Node: a PC has neither until you install them. What Install itself runs, and
 * what it falls back to, is machines/agent-install/plan.ts. Browser-safe.
 */
interface InstallCommands {
  readonly windows: string;
  readonly elsewhere: string;
}

/** A maker's PowerShell install script. Started from either Windows shell, whatever its script policy is. */
const script = (url: string): string => `powershell -ExecutionPolicy ByPass -c "irm '${url}' | iex"`;
const winget = (id: string): string => `winget install --id ${id} --exact`;

const COMMANDS = {
  codex: { windows: script('https://chatgpt.com/codex/install.ps1'), elsewhere: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh' },
  opencode: { windows: winget('Anomaly.OpenCode'), elsewhere: 'curl -fsSL https://opencode.ai/install | bash' },
  copilot: { windows: winget('GitHub.Copilot'), elsewhere: 'curl -fsSL https://gh.io/copilot-install | bash' },
  antigravity: { windows: script('https://antigravity.google/cli/install.ps1'), elsewhere: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
  cursor: { windows: script('https://cursor.com/install?win32=true'), elsewhere: 'curl https://cursor.com/install -fsS | bash' },
  kiro: { windows: script('https://cli.kiro.dev/install.ps1'), elsewhere: 'curl -fsSL https://cli.kiro.dev/install | bash' },
  gh: { windows: winget('GitHub.cli'), elsewhere: 'brew install gh' },
} as const satisfies Readonly<Record<string, InstallCommands>>;

export type InstallId = keyof typeof COMMANDS;

export const isInstallId = (id: string): id is InstallId => Object.hasOwn(COMMANDS, id);

export const installCommand = (id: InstallId, kind: ComputerKind = COMPUTER): string => COMMANDS[id][kind === 'windows' ? 'windows' : 'elsewhere'];

/** What to do without gh, in a sentence: "brew install gh, then gh auth login". */
export const GH_SETUP = `${installCommand('gh')}, then gh auth login`;

/** One install of an agent, as the screens follow it (workbench.agentInstalls). */
export interface AgentInstallRun {
  readonly id: string;
  /** `stopped`: you pressed Cancel. */
  readonly state: 'running' | 'done' | 'failed' | 'stopped';
  /** What it does now, in plain words ("Running OpenAI’s installer"). */
  readonly step: string;
  /** The end of what the installers printed. */
  readonly output: string;
  /** Failed: why, in plain words. */
  readonly error?: string;
}

/** One sign-in Beluga does itself, as the screens follow it (workbench.agentSignIns). */
export interface AgentSignInRun {
  readonly id: string;
  /** `browser`: its page is open in your browser, and it hears back by itself. `opening`: getting the link. `code`: `url` is open for you, and shows a code to paste. */
  readonly state: 'browser' | 'opening' | 'code' | 'checking' | 'done' | 'failed';
  readonly url?: string;
  /** Failed: why, in plain words. */
  readonly error?: string;
}
