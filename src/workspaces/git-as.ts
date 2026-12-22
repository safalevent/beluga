/**
 * On a factory, whose git and GitHub sign-in Beluga's own commands use in a folder (BLG-1746): a
 * member's Push or Commit button there acts as that member, as their agent's runs do. Unset
 * anywhere else, where the computer's own git answers.
 */
type GitAs = (cwd: string) => Readonly<Record<string, string>> | undefined;

let as: GitAs | undefined;
/** What needs a name or a sign-in. The rest (status, diff…) runs often and needs neither. */
const NEEDS = new Set(['push', 'fetch', 'pull', 'ls-remote', 'commit', 'merge', 'rebase', 'cherry-pick']);

export const attachGitAs = (of: GitAs | undefined): void => void (as = of);

/** git's subcommand, past its own options (`-c name=value`, `-C dir`). */
function subcommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c' || args[i] === '-C') i++;
    else if (!args[i]!.startsWith('-')) return args[i];
  }
  return undefined;
}

export const gitAs = (cwd: string, args: readonly string[]): Readonly<Record<string, string>> | undefined => (as && NEEDS.has(subcommand(args) ?? '') ? as(cwd) : undefined);
export const ghAs = (cwd: string): Readonly<Record<string, string>> | undefined => as?.(cwd);
