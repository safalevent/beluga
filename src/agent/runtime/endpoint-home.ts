import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { claudeHome } from '../../core/claude-code/launch.js';
import { belugaHome } from '../../core/home.js';
import { linkHome } from './linked-home.js';
import { settingsWithoutRouting } from './routing-env.js';

/**
 * Claude Code's folder for runs on a bring-your-own endpoint (DeepSeek, BigModel, Ollama…).
 *
 * Signed in to Claude, Claude Code sends that sign-in to whatever ANTHROPIC_BASE_URL says, over
 * ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY or an apiKeyHelper (2.1.x): the endpoint answered 401 and
 * had your token. Here Claude Code finds no sign-in: its sign-in is kept per folder (the Keychain
 * on a Mac, .credentials.json elsewhere), so the endpoint's key is the only one it has.
 *
 * Everything else is yours, linked from ~/.claude: skills, plugins, agents and commands, and
 * `projects`, so the conversations land where Beluga reads and resumes them. Your settings come as
 * a cleaned copy (see SETTINGS): no key helper or key variable in them reaches the endpoint, and
 * what a run changes in them never changes yours. Rebuilt on each run, so what you add to ~/.claude
 * shows up; a link to something gone goes. Its .claude.json here is its own, never yours (see OWN).
 */

/** What never comes along: your Claude sign-in. */
const KEPT_OUT = new Set(['.credentials.json']);
/**
 * What Claude Code keeps here on its own, never linked to yours: its .claude.json can hold an API
 * key (`primaryApiKey`) it would send to the endpoint. A link to yours is taken out.
 */
const OWN = new Set(['.claude.json']);
/** Settings files: copied, cleaned of every way to a key, never linked. */
export const SETTINGS = /^settings(\.[\w-]+)?\.json$/;
/** The folder, and what of yours didn't make it in (empty when everything did). */
export interface EndpointHome {
  readonly dir: string;
  readonly missed: readonly string[];
}

export function prepareEndpointHome(from: string = claudeHome(), into: string = path.join(belugaHome(), 'claude-endpoint')): EndpointHome {
  try {
    mkdirSync(into, { recursive: true, mode: 0o700 });
    // A sign-in that got in somehow goes.
    for (const name of KEPT_OUT) rmSync(path.join(into, name), { force: true, recursive: true });
    const missed = linkHome(from, into, { own: (name) => KEPT_OUT.has(name) || OWN.has(name), copied: (name, read) => (SETTINGS.test(name) ? settingsWithoutRouting(read()) : undefined) });
    return { dir: into, missed };
  } catch {
    // The run still goes, on a folder without your settings: never on your sign-in.
    return { dir: into, missed: ['your Claude Code folder'] };
  }
}

/** The folder alone, for a caller that has nowhere to say what's missing. */
export function endpointClaudeHome(from?: string, into?: string): string {
  return prepareEndpointHome(from, into).dir;
}
