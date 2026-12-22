import { INSTALL_LINE } from '../shared/install-line.js';
import { SSH_KEEPALIVE } from './ssh-pair.js';

/**
 * Repair a factory over SSH, from its admin's app: its Beluga stopped, so nothing there answers the
 * factory link. One ssh command, run in a terminal the admin sees and types into (a password goes to
 * ssh or sudo there, never to Beluga). On the factory it finds whose Beluga it is, puts the version
 * from before back when an update broke off halfway, and starts Beluga again. It deletes nothing, and
 * a Beluga that runs is restarted only on a yes.
 */

/** A host as it goes into a command: user@host or a Host of your ssh config, nothing a shell reads. */
export const REPAIR_HOST = /^[A-Za-z0-9_][A-Za-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._-]*)?$/;

/** The part that runs as the user Beluga runs as; $1 and $2: the folders Beluga may be in, in their home. */
export const REPAIR_THERE = `
say() { printf '%s\\n' "$*"; }
home=
for h in "$HOME/$1" "$HOME/$2"; do
  if [ -f "$h/factory/factory.json" ]; then home=$h; break; fi
done
if [ -z "$home" ] || ! cd "$home"; then say "There is no factory in $HOME."; exit 3; fi
# sudo gives no session of its own; Beluga's service is in this user's.
if [ -d "/run/user/$(id -u)" ]; then XDG_RUNTIME_DIR=/run/user/$(id -u); export XDG_RUNTIME_DIR; fi
if [ -n "$(find . -maxdepth 2 -path './.install.*/swap.sh' -mmin -4 2>/dev/null)" ]; then
  say "Beluga is being updated here right now. Wait a few minutes, then try again."
  exit 4
fi
if [ ! -x server/bin/beluga ] && [ -x server.old/bin/beluga ]; then
  say "An update broke off halfway. Putting the version from before back..."
  if [ -e server ]; then mv server "server.broken-$(date +%s)" || exit 1; fi
  mv server.old server || exit 1
fi
if [ ! -x server/bin/beluga ]; then
  say "Beluga's program is missing here. Its data is still in $home. Install it again as this user:"
  say "  ${INSTALL_LINE}"
  exit 5
fi
if server/bin/beluga status >/dev/null 2>&1; then
  say "Beluga already runs here. A restart stops the work going on now."
  printf 'Restart it? [y/N] '
  read -r answer </dev/tty || answer=
  case $answer in
    y | Y | yes) server/bin/beluga stop ;;
    *) say "Left as it is."; exit 6 ;;
  esac
fi
unit=beluga.service
[ "\${home##*/}" = .beluga-pre ] && unit=beluga-pre.service
systemctl --user reset-failed "$unit" >/dev/null 2>&1
server/bin/beluga up
`;

/** What ssh runs: the part above, as whoever Beluga runs as (you, or the service user through sudo). */
export function repairScript(homes: readonly [string, string]): string {
  const [a, b] = homes;
  return `
there=$(echo ${Buffer.from(REPAIR_THERE).toString('base64')} | base64 -d)
if [ -f "$HOME/${a}/factory/factory.json" ] || [ -f "$HOME/${b}/factory/factory.json" ]; then
  exec sh -c "$there" repair ${a} ${b}
elif ! id beluga >/dev/null 2>&1; then
  echo "No factory here for $(id -un), and no user called beluga. Sign in as the user Beluga runs as."
  exit 3
elif [ "$(id -u)" = 0 ]; then
  exec runuser -u beluga -- env HOME="$(getent passwd beluga | cut -d: -f6)" sh -c "$there" repair ${a} ${b}
else
  echo "Beluga runs as the user beluga here, so sudo may ask for your password on this computer."
  exec sudo -H -u beluga sh -c "$there" repair ${a} ${b}
fi
`;
}

/** The whole command, for any shell (base64: nothing in it to quote, on Windows either). */
export function repairCommand(host: string, homes: readonly [string, string]): string {
  if (!REPAIR_HOST.test(host)) throw new Error(`"${host}" isn’t a host to connect to.`);
  return `ssh -t ${SSH_KEEPALIVE.join(' ')} ${host} "echo ${Buffer.from(repairScript(homes)).toString('base64')} | base64 -d | sh"`;
}
