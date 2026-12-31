import { COMPUTER, type ComputerKind } from './assistant.js';

/**
 * The command that installs an agent's CLI (or gh), per system: what the screens show to copy and what
 * Install runs. Each is its maker's own. Windows' work in PowerShell and in Command Prompt alike, and
 * need neither bash nor Node: a PC has neither until you install them. Browser-safe.
 */
interface InstallCommands {
  readonly windows: string;
  readonly elsewhere: string;
}

/** A maker's PowerShell install script. Started from either Windows shell, whatever its script policy is. */
const script = (url: string): string => `powershell -ExecutionPolicy ByPass -c "irm '${url}' | iex"`;
const winget = (id: string): string => `winget install --id ${id} --exact`;

const COMMANDS = {
  codex: { windows: script('https://chatgpt.com/codex/install.ps1'), elsewhere: 'npm i -g @openai/codex' },
  opencode: { windows: winget('Anomaly.OpenCode'), elsewhere: 'npm i -g opencode-ai' },
  copilot: { windows: winget('GitHub.Copilot'), elsewhere: 'npm i -g @github/copilot' },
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
