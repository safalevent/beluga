import type { RuntimeStatus, SignInEnv } from '../types.js';
import { SUBSCRIPTION_SIGN_IN } from '../../../shared/subscriptions.js';
import { CODEX_MISSING, type CodexConnect, connectOn, findCodex, spawnAppServer } from './app-server.js';
import type { Model } from './protocol.js';
import { toCodexModelChoices } from './runner.js';

const STATUS_TIMEOUT_MS = 20_000;

export { CODEX_MISSING };
export const CODEX_SIGN_IN = 'Run codex login in Terminal, or sign in in the Codex app';

/**
 * Codex on this Mac (BLG-455): not installed, installed but not signed in, or ready with its
 * models. Asks a short-lived app-server (`account/read`, refreshing the login so an expired one
 * reads as signed out, then `model/list`); never signs in.
 */
export async function codexStatus(deps: { readonly connect?: CodexConnect; readonly bin?: string; readonly signInEnv?: SignInEnv } = {}): Promise<RuntimeStatus> {
  const fix = deps.signInEnv ? SUBSCRIPTION_SIGN_IN : CODEX_SIGN_IN;
  const bin = deps.bin ?? (deps.connect ? undefined : findCodex());
  if (!deps.connect && !bin) return { state: 'missing', fix: CODEX_MISSING, models: [] };
  const conn = await connectOn(deps.connect ?? spawnAppServer, deps.signInEnv)({ cwd: process.cwd(), ...(bin ? { bin } : {}) }).catch(() => undefined);
  if (!conn) return { state: 'missing', fix: CODEX_MISSING, models: [] };
  // What it says of the account counts even when a later question gets no answer.
  let said: { readonly email?: string | null } = {};
  try {
    const account = await conn.rpc.request<{ account: { readonly email?: unknown } | null; requiresOpenaiAuth: boolean }>('account/read', { refreshToken: true }, STATUS_TIMEOUT_MS);
    if (!account.account && account.requiresOpenaiAuth) return { state: 'signed_out', fix, models: [], email: null };
    // Signed in with ChatGPT it says whose account that is; with a key there's none.
    const email = account.account?.email;
    said = { email: typeof email === 'string' && email ? email : null };
    const models = await conn.rpc.request<{ data: Model[] }>('model/list', {}, STATUS_TIMEOUT_MS);
    return { state: 'ready', models: toCodexModelChoices(models.data), ...said };
  } catch {
    return { state: 'signed_out', fix, models: [], ...said };
  } finally {
    await conn.proc.kill();
  }
}
