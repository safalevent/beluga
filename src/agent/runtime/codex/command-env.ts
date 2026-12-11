/** Codex's `shell_environment_policy`, as config/read gives it (both its spellings of the filters). */
export interface ShellPolicy {
  readonly inherit?: string | null;
  readonly ignore_default_excludes?: boolean | null;
  readonly exclude?: readonly string[] | null;
  readonly include_only?: readonly string[] | null;
  readonly filters?: Readonly<Record<string, string>> | null;
  readonly set?: Readonly<Record<string, string>> | null;
}

type Env = Readonly<Record<string, string | undefined>>;

/** What Codex keeps from commands when you turn its default excludes on. */
const DEFAULT_EXCLUDES = ['*KEY*', '*SECRET*', '*TOKEN*'];

/**
 * Codex's commands see on another subscription what they see on your first one: what its app-server
 * runs with there (`its`) is taken out, and what it was kept from (`mains`, your variables) is put
 * back, as far as your own policy lets it through. A thread's config, to lay over yours.
 */
export function commandEnv(mains: Env, its: Env, policy: ShellPolicy = {}): Record<string, unknown> {
  const inherit = policy.inherit ?? 'all';
  // Only the system's basic variables get through, or none: nothing to take out or put back.
  if (inherit !== 'all') return {};
  const excluded = policy.filters ? Object.entries(policy.filters).flatMap(([pattern, what]) => (what === 'exclude' ? [pattern] : [])) : (policy.exclude ?? []);
  const refused = [...excluded, ...(policy.ignore_default_excludes === false ? DEFAULT_EXCLUDES : [])].map(matcher);
  const differs = [...new Set([...Object.keys(mains), ...Object.keys(its)])].filter((name) => mains[name] !== its[name]);
  const gone = differs.filter((name) => mains[name] === undefined);
  const back = differs.filter((name) => mains[name] !== undefined && policy.set?.[name] === undefined && !refused.some((r) => r.test(name)));
  return {
    ...(gone.length ? (policy.filters ? { 'shell_environment_policy.filters': Object.fromEntries(gone.map((name) => [name, 'exclude'])) } : { 'shell_environment_policy.exclude': [...excluded, ...gone] }) : {}),
    ...(back.length ? { 'shell_environment_policy.set': Object.fromEntries(back.map((name) => [name, mains[name]])) } : {}),
  };
}

/** A pattern of Codex's: `*` any characters, `?` one, in any letter case. */
const matcher = (pattern: string): RegExp => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`, 'i');
