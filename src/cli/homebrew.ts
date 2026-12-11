/**
 * The server install that came from Homebrew (`brew install beluga-labs/beluga/beluga-server`,
 * BLG-1240): its bundle sits in a versioned keg, <prefix>/Cellar/<formula>/<version>/libexec.
 * Homebrew updates it (`brew upgrade`), not the install script, and a path that outlives an
 * upgrade goes through <prefix>/opt/<formula>, which always points at the newest keg.
 */
export interface HomebrewInstall {
  /** Homebrew's prefix: /opt/homebrew, /usr/local or /home/linuxbrew/.linuxbrew. */
  readonly prefix: string;
  /** The formula's name, as `brew upgrade` takes it. */
  readonly formula: string;
  /** The bundle's folder through opt/, which stays put across upgrades. */
  readonly stableRoot: string;
}

/** The tap people install from. */
export const HOMEBREW_TAP = 'beluga-labs/beluga';

const KEG = /^(.+)\/Cellar\/([^/]+)\/[^/]+\/libexec\/?$/;

/** The Homebrew install a server root is in, if it is one. */
export function homebrewInstall(serverRoot: string | undefined): HomebrewInstall | undefined {
  const m = serverRoot ? KEG.exec(serverRoot) : null;
  if (!m) return undefined;
  const [, prefix, formula] = m as unknown as [string, string, string];
  return { prefix, formula, stableRoot: `${prefix}/opt/${formula}/libexec` };
}

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * What `beluga update` runs on a Homebrew install: `brew upgrade`, then Beluga started again on the
 * new version when it was running (as the install script does).
 */
export function homebrewUpdateScript(install: HomebrewInstall): string {
  const brew = shq(`${install.prefix}/bin/brew`);
  const beluga = shq(`${install.stableRoot}/bin/beluga`);
  return [
    `if ${beluga} status >/dev/null 2>&1; then was=1; else was=0; fi`,
    `${brew} upgrade ${shq(`${HOMEBREW_TAP}/${install.formula}`)} || exit $?`,
    `if [ "$was" = 1 ]; then ${beluga} stop >/dev/null 2>&1; ${beluga} up >/dev/null 2>&1 || { echo "Beluga was running but didn't start again: \\\`beluga logs\\\` says why." >&2; exit 1; }; fi`,
  ].join('\n');
}
