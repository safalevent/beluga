import type { SubscriptionRuntime } from '../../shared/subscriptions.js';

/**
 * What decides where an agent's CLI sends requests and how it signs in, besides its own login: the
 * one rule for every run that must not follow yours (another subscription, subscription-home.ts; a
 * bring-your-own endpoint, endpoint-home.ts). A gateway, a cloud provider, a key or a profile of
 * your own is your first sign-in's: another account's login sent there would be given away.
 *
 * Read from Claude Code 2.1's and Codex 0.175's own code. Each is the start of a name, or a whole
 * one when it ends with `=`. Browser-safe, and plain enough for a shell script (core/sign-in-script.ts).
 */
export const ROUTING_NAMES: Readonly<Record<SubscriptionRuntime, readonly string[]>> = {
  claude: [
    // Keys, tokens, gateways, headers, profiles, the models of a gateway, Foundry, Bedrock and Vertex addresses.
    'ANTHROPIC_',
    'AWS_BEARER_TOKEN_BEDROCK=',
    'CLAUDE_CODE_API_',
    'CLAUDE_CODE_CUSTOM_OAUTH_',
    'CLAUDE_CODE_GATEWAY_',
    'CLAUDE_CODE_HOST_AUTH_',
    'CLAUDE_CODE_HOST_CREDS_',
    'CLAUDE_CODE_HOST_GATEWAY_',
    'CLAUDE_CODE_OAUTH_',
    'CLAUDE_CODE_PROVIDER_',
    'CLAUDE_CODE_SESSION_ACCESS_TOKEN=',
    'CLAUDE_CODE_SKIP_',
    'CLAUDE_CODE_USE_',
    'CLAUDE_CONFIG_DIR=',
    // Names the Keychain item, over the folder's own.
    'CLAUDE_SECURESTORAGE_',
  ],
  codex: [
    // Read by the app-server over the folder's own login.
    'CODEX_ACCESS_TOKEN=',
    'CODEX_AGENT_IDENTITY_',
    'CODEX_API_KEY=',
    'CODEX_APP_SERVER_LOGIN_',
    'CODEX_AUTHAPI_',
    'CODEX_CONNECTORS_TOKEN=',
    'CODEX_HOME=',
    'CODEX_REFRESH_TOKEN_URL_OVERRIDE=',
    'CODEX_REVOKE_TOKEN_URL_OVERRIDE=',
    'CODEX_SQLITE_HOME=',
    'OPENAI_BASE_URL=',
    'OPENAI_FEDERATION_',
    'OPENAI_IDENTITY_',
    'OPENAI_ORGANIZATION=',
    'OPENAI_PROJECT=',
    'OPENAI_SPIFFE_',
    'OPENAI_WORKLOAD_',
    // Not OPENAI_API_KEY: the app-server never signs in with it, and an MCP server of yours may need it.
  ],
};

/** Named like the others, but about how Claude Code works here, not where it sends anything. */
const NOT_ROUTING: ReadonlySet<string> = new Set(['CLAUDE_CODE_USE_POWERSHELL_TOOL', 'CLAUDE_CODE_USE_NATIVE_FILE_SEARCH', 'CLAUDE_CODE_SKIP_PROMPT_HISTORY']);

/** Claude settings that fetch a credential, or say which account or gateway to sign in to. */
const ROUTING_SETTINGS: ReadonlySet<string> = new Set(['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'forceLoginMethod', 'forceLoginOrgUUID', 'forceLoginGatewayUrl', 'modelOverrides']);

type Env = Readonly<Record<string, string | undefined>>;

/** Whether a variable is one of them (in any letter case, as Windows has it). */
export function isRouting(runtime: SubscriptionRuntime, name: string): boolean {
  const whole = `${name.toUpperCase()}=`;
  return !NOT_ROUTING.has(name.toUpperCase()) && ROUTING_NAMES[runtime].some((start) => whole.startsWith(start));
}

/** The environment without them. */
function withoutRouting(runtime: SubscriptionRuntime, env: Env): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && !isRouting(runtime, e[0])));
}

/** The environment that runs the CLI on another subscription: nothing of your first one's, then its own (`signInEnv`). */
export const onSignIn = (runtime: SubscriptionRuntime, env: Env, signInEnv: Readonly<Record<string, string>>): Record<string, string> => ({ ...withoutRouting(runtime, env), ...signInEnv });

/** Claude settings without them: the settings themselves, and those in their `env`. */
export function settingsWithoutRouting(settings: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const kept = Object.fromEntries(Object.entries(settings).filter(([key]) => !ROUTING_SETTINGS.has(key)));
  const env = settings.env;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return kept;
  return { ...kept, env: Object.fromEntries(Object.entries(env).filter(([name]) => !isRouting('claude', name))) };
}
