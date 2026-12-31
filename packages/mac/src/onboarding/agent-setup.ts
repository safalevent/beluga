// Relative, not @beluga: tests at the repo's root import this file too.
import { KNOWN_RUNTIMES, type RuntimeChoice, type RuntimeState } from '../../../../src/shared/agent-runtimes.js';
import { installCommand } from '../../../../src/shared/agent-installs.js';
import { keyPlatform } from '../lib/shortcuts-model.js';
import { thisComputer } from '../lib/os-words.js';

/**
 * Your agents, found (BLG-507): each runtime Beluga knows with where it stands on this Mac (ready,
 * not signed in, not installed, no endpoint) and the one thing to do about it. Onboarding's "Your
 * agents" step and Settings › Agent draw the same rows. Pure, so it's tested without a screen.
 */

/** How to get a runtime Beluga doesn't come with, when Install can't: its download page, and its command for a terminal. */
export const INSTALLS: Readonly<Record<string, { readonly page: string; readonly command: string }>> = {
  codex: { page: 'https://developers.openai.com/codex', command: installCommand('codex', keyPlatform()) },
  opencode: { page: 'https://opencode.ai/download', command: installCommand('opencode', keyPlatform()) },
  copilot: { page: 'https://github.com/features/copilot/cli', command: installCommand('copilot', keyPlatform()) },
  antigravity: { page: 'https://antigravity.google/docs/getting-started?tab=cli', command: installCommand('antigravity', keyPlatform()) },
};

/** What to do about a runtime that isn't ready: its sign-in, its install, or a local endpoint. */
export type AgentFix = 'sign_in' | 'install' | 'set_up';

export interface AgentRow {
  readonly id: string;
  /** Its name for people ("Claude", "Codex", "Local model"). */
  readonly label: string;
  /** Undefined while it hasn't been asked yet. */
  readonly state: RuntimeState | undefined;
  /** The state in two words, for its chip. */
  readonly words: string;
  /** One line under its name: what it is, or what's missing. */
  readonly detail: string;
  readonly fix?: AgentFix;
}

export const STATE_WORDS: Readonly<Record<RuntimeState, string>> = {
  ready: 'Ready',
  signed_out: 'Not signed in',
  missing: 'Not installed',
  no_endpoint: 'No endpoint',
};

export const FIX_LABEL: Readonly<Record<AgentFix, string>> = { sign_in: 'Sign In', install: 'Install', set_up: 'Set Up…' };

/** A row's button: "Sign In", "Install Codex", "Set Up…". */
export const fixLabel = (row: Pick<AgentRow, 'label' | 'fix'>): string => (row.fix === 'install' ? `Install ${row.label}` : row.fix ? FIX_LABEL[row.fix] : '');

/** Where a runtime stands: what it said once asked, else ready when it runs here; undefined: not asked yet. */
export function stateOf(r: RuntimeChoice, checked: boolean): RuntimeState | undefined {
  if (r.state) return r.state;
  if (r.available) return 'ready';
  return checked ? (r.id === 'local' ? 'no_endpoint' : 'missing') : undefined;
}

const DETAIL: Readonly<Record<string, Partial<Record<RuntimeState, string>> & { readonly ready: string }>> = {
  claude: {
    ready: 'Anthropic’s coding agent, through Claude Code. It comes with Beluga.',
    signed_out: 'It comes with Beluga. Sign in once with your Claude account or an API key.',
    missing: 'It comes with Beluga. Sign in once with your Claude account or an API key.',
  },
  codex: {
    ready: 'OpenAI’s coding agent, through the Codex app or its command line.',
    signed_out: 'Installed. Sign in once with your ChatGPT account or an API key.',
    missing: `OpenAI’s coding agent. Beluga can install it on ${thisComputer()}.`,
  },
  opencode: {
    ready: 'The open-source coding agent, on the models you set up in it (its free ones too).',
    signed_out: 'Installed. Add a model provider once (opencode auth login).',
    missing: `The open-source coding agent. Beluga can install it on ${thisComputer()}.`,
  },
  copilot: {
    ready: 'GitHub’s coding agent, through Copilot CLI. Copilot Free works, on Auto.',
    signed_out: 'Installed. Sign in once with your GitHub account (copilot login), and turn on Copilot for it (Free is enough).',
    missing: `GitHub’s coding agent. Beluga can install it on ${thisComputer()}.`,
  },
  antigravity: {
    // agent-wording: claude (the Claude models Antigravity's plans offer, by name)
    ready: 'Google’s coding agent, through the Antigravity CLI, on the models your Antigravity plan has (Gemini, Claude and more).',
    signed_out: 'Installed. Sign in once with your Google account.',
    missing: `Google’s coding agent. Beluga can install it on ${thisComputer()}.`,
  },
  local: {
    ready: `A model of your own: Ollama on ${thisComputer()}, or an endpoint you added. Free.`,
    no_endpoint: `Ollama on ${thisComputer()}, or any endpoint you add. Free, on your own models.`,
  },
};

function fixOf(id: string, state: RuntimeState | undefined): AgentFix | undefined {
  if (state === 'signed_out') return id === 'local' ? 'set_up' : 'sign_in';
  if (state === 'no_endpoint') return 'set_up';
  if (state === 'missing') return id === 'local' ? 'set_up' : id === 'claude' ? 'sign_in' : INSTALLS[id] ? 'install' : undefined;
  return undefined;
}

/** The rows, in the pickers' order. `checked`: every runtime has been asked at least once. */
export function agentRows(runtimes: readonly RuntimeChoice[], checked: boolean): AgentRow[] {
  // The fixed agents, and Antigravity: it's one of the ACP agents, so the pickers have it only once it's added, but
  // it's offered here like the others (Install adds it). The other ACP agents have their own rows, in Settings › Agent › ACP agents.
  const listed = KNOWN_RUNTIMES.flatMap((k): RuntimeChoice[] => {
    const here = runtimes.find((r) => r.id === k.id);
    return here ? [here] : k.acp && runtimes.length ? [{ id: k.id, label: k.label, available: false }] : [];
  });
  return listed.map((r) => {
    const state = stateOf(r, checked);
    const known = DETAIL[r.id];
    const detail = (state && known?.[state]) ?? (state === 'ready' || !state ? (known?.ready ?? '') : (r.fix ?? r.why ?? ''));
    const fix = fixOf(r.id, state);
    return { id: r.id, label: r.label, state, words: state ? STATE_WORDS[state] : 'Checking…', detail, ...(fix ? { fix } : {}) };
  });
}

/** How often the agents are asked again while one is still being installed or signed in to. */
export const AGENT_RECHECK_MS = 5_000;

/**
 * Whether an agent could turn ready any moment now (Codex installing, a sign-in in Terminal or in
 * Beluga's own terminal), so it's worth asking again on its own. A local model waits for Set Up….
 */
export function awaitingAgent(rows: readonly AgentRow[]): boolean {
  return rows.some((r) => r.id !== 'local' && r.state !== undefined && r.state !== 'ready');
}

/**
 * Who should be your agent once they're found: yours, when it's ready; else the first that is
 * (Claude Code before Codex before a local model); undefined when none is (yours stays).
 */
export function pickDefault(rows: readonly AgentRow[], mine: string): string | undefined {
  if (rows.find((r) => r.id === mine)?.state === 'ready') return mine;
  return rows.find((r) => r.state === 'ready')?.id;
}

/**
 * How the onboarding shows them: the ready ones first and the rest behind one line. With none ready,
 * Claude's sign-in is first, as it comes with Beluga.
 */
export function shownAgents(rows: readonly AgentRow[]): { readonly ready: readonly AgentRow[]; readonly first: readonly AgentRow[]; readonly rest: readonly AgentRow[] } {
  const ready = rows.filter((r) => r.state === 'ready');
  const first = ready.length ? ready : rows.filter((r) => r.id === 'claude');
  return { ready, first, rest: rows.filter((r) => !first.includes(r)) };
}
