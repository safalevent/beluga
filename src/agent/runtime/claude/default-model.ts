import { readFileSync, unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { claudeHome } from '../../../core/claude-code/launch.js';
import { modelName } from '../../../shared/agent-label.js';

/**
 * What "Default" runs on. Claude Code's own list always calls it the account's default, but with no
 * model asked for, a new conversation takes the one your settings.json or ANTHROPIC_MODEL names, and
 * a resumed one keeps the model it was last on. Asked for `default`, it skips your settings. So
 * Beluga works it out here: the picker says it, and a resumed or switched conversation asks for it.
 */

/** Claude Code's word for the account's own default. */
const ACCOUNT_DEFAULT = 'default';
/** An alias or id asking for the long context (`opus[1m]`). */
const LONG_CONTEXT = /\[1m\]$/i;
const SETTINGS_POLL_MS = 5000;

export interface DefaultModelOf {
  /** The environment the run is launched with. */
  readonly env?: NodeJS.ProcessEnv;
  /** The run loads your settings.json (ownerSettings in runner.ts). */
  readonly settings: boolean;
  /** On another subscription: the variables that name models are emptied there (settings-over.ts), `model` isn't. */
  readonly subscribed?: boolean;
}

const words = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

const settingsFile = (): string => path.join(claudeHome(), 'settings.json');

function yourSettings(): { readonly model?: string; readonly envModel?: string } {
  try {
    const said = JSON.parse(readFileSync(settingsFile(), 'utf8')) as { model?: unknown; env?: { ANTHROPIC_MODEL?: unknown } } | null;
    const model = words(said?.model);
    const envModel = words(said?.env?.ANTHROPIC_MODEL);
    return { ...(model ? { model } : {}), ...(envModel ? { envModel } : {}) };
  } catch {
    // No settings, or not readable as JSON: Claude Code goes without them too.
    return {};
  }
}

/** The model your own setup names for a run that picked none; undefined: the account's default. */
export function setupModel({ env = process.env, settings, subscribed }: DefaultModelOf): string | undefined {
  const yours = settings ? yourSettings() : {};
  const model = (subscribed ? undefined : (yours.envModel ?? words(env.ANTHROPIC_MODEL))) ?? yours.model;
  return model === ACCOUNT_DEFAULT ? undefined : model;
}

/** The model to ask Claude Code for, by name, when a conversation goes back to Default. */
export const defaultModel = (of: DefaultModelOf): string => setupModel(of) ?? ACCOUNT_DEFAULT;

/** A model Claude Code lists (the SDK's ModelInfo, what's read of it). */
export interface ListedModel {
  readonly value: string;
  readonly resolvedModel?: string;
  readonly displayName: string;
  readonly description: string;
  readonly supportedEffortLevels?: readonly string[];
}

/** Claude Code's list with its Default row saying the model `setup` names (an alias or a full id), and that model's efforts. */
export function withSetupDefault(models: readonly ListedModel[], setup: string | undefined): readonly ListedModel[] {
  if (!setup) return models;
  const named = (want: string): ListedModel | undefined => models.find((m) => m.value !== ACCOUNT_DEFAULT && (m.value === want || m.resolvedModel === want));
  const row = named(setup) ?? named(setup.replace(LONG_CONTEXT, ''));
  // With its version, from the id it resolves to: a row's own words don't always say it.
  const name = row && !row.resolvedModel ? row.displayName : modelName((row?.resolvedModel ?? setup).replace(LONG_CONTEXT, ''));
  return models.map((m) => {
    if (m.value !== ACCOUNT_DEFAULT) return m;
    const { supportedEffortLevels: _account, ...rest } = m;
    return { ...rest, description: `${name} · From your Claude Code setup`, ...(row?.supportedEffortLevels ? { supportedEffortLevels: row.supportedEffortLevels } : {}) };
  });
}

/** Tells when your settings.json names another model, so the picker's Default is asked again. */
export function watchSetupModel(onChange: () => void): () => void {
  const file = settingsFile();
  let last = setupModel({ settings: true });
  const look = (): void => {
    const now = setupModel({ settings: true });
    if (now === last) return;
    last = now;
    onChange();
  };
  watchFile(file, { interval: SETTINGS_POLL_MS, persistent: false }, look);
  return () => unwatchFile(file, look);
}
