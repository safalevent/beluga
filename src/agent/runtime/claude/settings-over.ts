import { readFileSync } from 'node:fs';
import path from 'node:path';
import { settingsWithoutRouting } from '../routing-env.js';
import { claudeSettingsRouting } from '../subscription-home.js';
import { type RunFile, writeRunFile } from './run-file.js';

/**
 * Claude Code on another subscription reads your own settings.json (it's linked: subscription-home.ts),
 * and your gateway, cloud provider or key may be in it. They're your first subscription's alone, so
 * these settings go over it, as `--settings`: Claude Code takes them before yours, and keeps to
 * them when your file changes while it runs. No copy of your settings.json is made.
 */

/** What decides where Claude Code 2.1 sends requests, signs in, and names its models (its own list of variables). An empty one counts as not set. */
const VARIABLES = [
  ...['API_HOST', 'API_KEY', 'AUTH_TOKEN', 'BASE_URL', 'BETAS', 'CONFIG_DIR', 'CUSTOM_HEADERS', 'FEDERATION_RULE_ID', 'IDENTITY_TOKEN', 'IDENTITY_TOKEN_FILE', 'ORGANIZATION_ID', 'PROFILE', 'SCOPE', 'SERVICE_ACCOUNT_ID', 'UNIX_SOCKET', 'WORKSPACE_ID'],
  ...['AWS_API_KEY', 'AWS_BASE_URL', 'AWS_WORKSPACE_ID', 'BEDROCK_BASE_URL', 'BEDROCK_MANTLE_BASE_URL', 'BEDROCK_REGION_PREFIX', 'BEDROCK_SERVICE_TIER', 'FOUNDRY_API_KEY', 'FOUNDRY_AUTH_TOKEN', 'FOUNDRY_BASE_URL', 'FOUNDRY_RESOURCE'],
  ...['GOOGLE_CLOUD_BASE_URL', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_WORKSPACE_ID', 'VERTEX_BASE_URL', 'VERTEX_PROJECT_ID'],
  ...['CUSTOM_MODEL_OPTION', 'DEFAULT_FABLE_MODEL', 'DEFAULT_HAIKU_MODEL', 'DEFAULT_MODEL', 'DEFAULT_OPUS_MODEL', 'DEFAULT_SONNET_MODEL', 'MODEL', 'SMALL_FAST_MODEL'],
]
  .map((name) => `ANTHROPIC_${name}`)
  .concat('AWS_BEARER_TOKEN_BEDROCK')
  .concat(
    [
      ...['API_BASE_URL', 'API_KEY_FILE_DESCRIPTOR', 'CUSTOM_OAUTH_URL', 'GATEWAY_HINT_HEADERS', 'GATEWAY_TOKEN_FILE_DESCRIPTOR', 'HOST_AUTH_ENV_VAR', 'HOST_CREDS_FILE', 'HOST_GATEWAY_LINEAGE', 'PROVIDER_MANAGED_BY_HOST', 'SESSION_ACCESS_TOKEN'],
      ...['OAUTH_CLIENT_ID', 'OAUTH_REFRESH_TOKEN', 'OAUTH_SCOPES', 'OAUTH_TOKEN', 'OAUTH_TOKEN_FILE_DESCRIPTOR'],
      ...['ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD', 'BEDROCK', 'FOUNDRY', 'GATEWAY', 'MANTLE', 'VERTEX'].map((name) => `USE_${name}`),
      ...['ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD', 'BEDROCK', 'FOUNDRY', 'MANTLE', 'VERTEX'].map((name) => `SKIP_${name}_AUTH`),
    ].map((name) => `CLAUDE_CODE_${name}`),
  );

type Settings = Readonly<Record<string, unknown>>;

/** The settings over yours on that subscription (`signInEnv`: its variables). `under`: more of them, ours still first. */
export function settingsOver(signInEnv: Readonly<Record<string, string>>, under: Settings = {}): Settings & { readonly env: Readonly<Record<string, string>> } {
  const dir = signInEnv.CLAUDE_CONFIG_DIR ?? '';
  const emptied = Object.fromEntries([...VARIABLES, ...Object.keys(claudeSettingsRouting())].map((name) => [name, '']));
  return {
    ...under,
    apiKeyHelper: '',
    awsAuthRefresh: '',
    awsCredentialExport: '',
    gcpAuthRefresh: '',
    modelOverrides: {},
    // Never empty: that would be your first sign-in's Keychain item.
    env: { ...(under.env as Record<string, string> | undefined), ...emptied, CLAUDE_CONFIG_DIR: dir, CLAUDE_SECURESTORAGE_CONFIG_DIR: dir },
  };
}

/** The same for a command of Claude Code's (`claude auth login`), before its name. `login`: the kind you chose, over one your settings ask for. */
export const settingsArgs = (signInEnv: Readonly<Record<string, string>>, login?: 'claudeai' | 'console'): string[] => ['--settings', JSON.stringify({ ...settingsOver(signInEnv), ...(login ? { forceLoginMethod: login, forceLoginOrgUUID: '' } : {}) })];

/**
 * The settings of one run there: ours over the ones your own `--settings` launch flag names (`flag`),
 * as Claude Code takes only one, with `more` of Beluga's. With yours in them they go in a `file`, as
 * arguments show in `ps`. The caller removes it once that Claude Code has ended, never before: it
 * would go back to your settings.json.
 */
export function settingsFor(signInEnv: Readonly<Record<string, string>>, flag: string | null | undefined, cwd: string, more: Settings = {}, home?: string): { readonly settings: Settings; readonly file?: RunFile } {
  const yours = settingsFlag(flag, cwd);
  const settings = settingsOver(signInEnv, { ...yours, ...more });
  return { settings, ...(Object.keys(yours).length ? { file: writeRunFile('settings', settings, home) } : {}) };
}

/** What that flag says (a file, or the settings themselves), without its keys and routes. */
function settingsFlag(value: string | null | undefined, cwd: string): Settings {
  if (!value) return {};
  try {
    return settingsWithoutRouting(JSON.parse(value.trimStart().startsWith('{') ? value : readFileSync(path.resolve(cwd, value), 'utf8')) as Settings);
  } catch {
    return {};
  }
}

/** Your `claude` flags without that one, and what it said. */
export function takeSettings(args: readonly string[]): { readonly args: readonly string[]; readonly settings?: string } {
  const at = args.findIndex((a) => a === '--settings' || a.startsWith('--settings='));
  if (at < 0) return { args };
  const inline = args[at]!.startsWith('--settings=');
  const settings = inline ? args[at]!.slice('--settings='.length) : args[at + 1];
  return { args: [...args.slice(0, at), ...args.slice(at + (inline ? 1 : 2))], ...(settings ? { settings } : {}) };
}
