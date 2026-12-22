#!/bin/sh
# Beluga on a server (Linux or macOS), with nothing to install first and no sudo:
#
#   curl -fsSL https://github.com/beluga-labs/beluga/releases/latest/download/install.sh | sh
#
# Puts Beluga (with its own Node) in ~/.beluga/server and links `beluga` into ~/.local/bin.
# Run it again (or `beluga update`) to update in place; a running Beluga is restarted on the new one.
#   BELUGA_VERSION=v2.1.0-mac   that release instead of the latest
#   BELUGA_DOWNLOAD_URL=…       the tarball from elsewhere (a mirror, file:// in CI)
#   BELUGA_BIN_DIR=…            where to link `beluga` (default ~/.local/bin)
#
# As root on Linux (`curl … | sudo sh`), it installs for a service user instead (BLG-1650): it makes
# the user (BELUGA_USER, default beluga) if needed, puts Beluga in that user's ~/.beluga/server (it
# updates itself there without sudo), links `beluga` into /usr/local/bin and turns lingering on, so
# `sudo beluga factory setup` (or `sudo -iu beluga beluga factory setup`) goes on from there.
#
#   sh install.sh <bundle.tar.gz>   install that bundle file instead of downloading one
#   BELUGA_CHANNEL=pre              Beluga Pre (BLG-1649): a file from `npm run build:pre`, in
#                                   ~/.beluga-pre, as `beluga-pre`, beside Beluga
set -eu

REPO=beluga-labs/beluga

say() { printf '%s\n' "$*"; }
fail() {
  printf 'Beluga could not be installed: %s\n' "$*" >&2
  exit 1
}

# The swap, as a script of its own: stop Beluga, put the new version in place, start it again. Whatever
# fails, the old version goes back. Its arguments: the installed folder, the new one, whether Beluga
# runs, the scratch folder (the exit code goes to its `result`) and the installer's pid.
swap_script() {
  cat <<'SWAP'
dest=$1 new=$2 running=$3 tmp=$4 installer=$5
finish() {
  echo "$1" >"$tmp/result.part" && mv "$tmp/result.part" "$tmp/result"
  # The installer reads the result and tidies up; when it's gone, that's done here.
  kill -0 "$installer" 2>/dev/null || rm -rf "$tmp"
  exit "$1"
}
start() { [ "$running" = 0 ] || "$dest/bin/beluga" up </dev/null >/dev/null 2>&1 || "$dest/bin/beluga" status </dev/null >/dev/null 2>&1; }
[ "$running" = 0 ] || "$dest/bin/beluga" stop </dev/null >/dev/null 2>&1
rm -rf "$dest.old"
if [ -d "$dest" ] && ! mv "$dest" "$dest.old"; then
  start
  finish 1
fi
if ! mv "$new" "$dest"; then
  if [ -d "$dest.old" ]; then mv "$dest.old" "$dest" && start; fi
  finish 1
fi
if ! start; then
  "$dest/bin/beluga" stop </dev/null >/dev/null 2>&1
  mv "$dest" "$new" && mv "$dest.old" "$dest" && start
  finish 2
fi
rm -rf "$dest.old"
finish 0
SWAP
}

# Run the swap apart from this installer: started from an agent or a terminal inside Beluga, the
# installer ends when Beluga stops, and the swap must still finish and start Beluga again.
swap_apart() {
  if [ "$os" = linux ] && systemctl --user is-active "$unit" >/dev/null 2>&1; then
    # A unit of its own: stopping Beluga's service may end everything the service started.
    systemd-run --user --collect --quiet --setenv=PATH="$PATH" --setenv=HOME="$HOME" ${BELUGA_HOME:+--setenv=BELUGA_HOME="$BELUGA_HOME"} \
      -- sh "$@" >/dev/null 2>&1 && return 0
  fi
  if command -v setsid >/dev/null 2>&1; then
    (setsid sh "$@" </dev/null >/dev/null 2>&1 &)
  elif command -v perl >/dev/null 2>&1; then
    (perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' sh "$@" </dev/null >/dev/null 2>&1 &)
  else
    (nohup sh "$@" </dev/null >/dev/null 2>&1 &)
  fi
}

# Everything in a function, so a download cut short runs nothing.
main() {
  case $(uname -s) in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "Beluga's server runs on Linux and macOS, not $(uname -s)." ;;
  esac
  case $(uname -m) in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "Beluga runs on x64 and arm64 computers, not $(uname -m)." ;;
  esac
  # A Mac that reports x64 under Rosetta is an Apple silicon one.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi

  file=beluga-server-$os-$arch.tar.gz
  if [ -n "${BELUGA_DOWNLOAD_URL:-}" ]; then
    url=$BELUGA_DOWNLOAD_URL
  elif [ -n "${BELUGA_VERSION:-}" ]; then
    url=https://github.com/$REPO/releases/download/$BELUGA_VERSION/$file
  else
    url=https://github.com/$REPO/releases/latest/download/$file
  fi

  channel=${BELUGA_CHANNEL:-stable}
  case $channel in
    stable) home_name=.beluga name=beluga unit=beluga.service ;;
    pre)
      home_name=.beluga-pre name=beluga-pre unit=beluga-pre.service
      [ -n "${1:-}" ] || fail "Beluga Pre isn't published anywhere: give it the file \`npm run build:pre\` made (sh install.sh <file>)."
      ;;
    *) fail "BELUGA_CHANNEL is stable or pre, not $channel." ;;
  esac
  home_dir=${BELUGA_HOME:-$HOME/$home_name}
  bin_dir=${BELUGA_BIN_DIR:-$HOME/.local/bin}
  svc=
  if [ "$os" = linux ] && [ "$(id -u)" = 0 ] && [ -z "${BELUGA_HOME:-}" ]; then
    svc=${BELUGA_USER:-beluga}
    if ! id "$svc" >/dev/null 2>&1; then
      useradd --create-home --shell /bin/bash "$svc" || fail "couldn't make the user $svc (set BELUGA_USER to use another)"
      say "Made the user $svc: Beluga runs as it, never as root."
    fi
    svc_home=$(getent passwd "$svc" | cut -d: -f6)
    [ -n "$svc_home" ] && [ -d "$svc_home" ] || fail "the user $svc has no home folder"
    home_dir=$svc_home/$home_name
    bin_dir=${BELUGA_BIN_DIR:-/usr/local/bin}
  fi
  dest=$home_dir/server
  mkdir -p "$home_dir"
  # An update cut off halfway left the version from before aside: put it back first.
  if [ ! -e "$dest" ] && [ -x "$dest.old/bin/beluga" ]; then mv "$dest.old" "$dest"; fi
  # Unpacked beside where it goes (the same disk), so swapping it in is a rename.
  tmp=$(mktemp -d "$home_dir/.install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' HUP INT TERM

  if [ -n "${1:-}" ]; then
    [ -f "$1" ] || fail "there's no file $1"
    say "Installing Beluga from $1…"
    cp "$1" "$tmp/$file"
  else
  say "Downloading Beluga for ${os}-${arch}…"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --progress-bar -o "$tmp/$file" "$url" || fail "couldn't download $url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --show-progress -O "$tmp/$file" "$url" || fail "couldn't download $url"
  else
    fail "it needs curl or wget to download itself. Install one, then run this again."
  fi
  fi
  tar -xzf "$tmp/$file" -C "$tmp" || fail "the download isn't a Beluga bundle (try again; it may have been cut short)"
  [ -x "$tmp/beluga/bin/beluga" ] || fail "the download has no beluga command in it"
  bundled=$(cat "$tmp/beluga/CHANNEL" 2>/dev/null || echo stable)
  [ "$bundled" = "$channel" ] || fail "that bundle is Beluga's $bundled channel, not $channel (set BELUGA_CHANNEL=$bundled to install it)"
  "$tmp/beluga/node/node" --version >/dev/null 2>&1 || fail "its Node doesn't run on this computer (Linux needs glibc 2.28 or later: Ubuntu 20.04, Debian 10, RHEL 8 and newer)"

  # Beluga running from the old copy: stop it, swap, start it on the new one (swap_script).
  was_running=0
  if [ -n "$svc" ]; then
    :
  elif [ -x "$dest/bin/beluga" ] && "$dest/bin/beluga" status >/dev/null 2>&1; then
    was_running=1
  fi
  swap_script >"$tmp/swap.sh"
  set -- "$tmp/swap.sh" "$dest" "$tmp/beluga" "$was_running" "$tmp" "$$"
  if [ "$was_running" = 1 ]; then
    # From here the scratch folder is the swap's: ending this installer must not take the new version away.
    trap - EXIT HUP INT TERM
    swap_apart "$@"
    waited=0
    # Stopping takes up to 20 seconds, and each start (the new version, or the old one again) up to 60.
    while [ ! -f "$tmp/result" ] && [ "$waited" -lt 180 ]; do
      sleep 1
      waited=$((waited + 1))
    done
    [ -f "$tmp/result" ] || fail "the update is taking too long. \`$name status\` says whether Beluga runs."
  else
    sh "$@" || true
  fi
  result=$(cat "$tmp/result" 2>/dev/null || echo 1)
  rm -rf "$tmp"
  case $result in
    0) ;;
    2) fail "the new version didn't start, so the version from before is back. \`$name logs\` says why." ;;
    *) fail "the new version couldn't be put in $dest. The version from before is still there, if there was one." ;;
  esac

  mkdir -p "$bin_dir"
  ln -sf "$dest/bin/beluga" "$bin_dir/$name"
  say "Installed $("$dest/bin/beluga" version) in $dest"
  if [ -n "$svc" ]; then
    chown -R "$svc:" "$home_dir"
    loginctl enable-linger "$svc" >/dev/null 2>&1 || true
    svc_uid=$(id -u "$svc")
    # A service that runs it now: started again on the new version.
    if [ -f "/etc/systemd/system/$unit" ]; then
      systemctl try-restart "$unit" >/dev/null 2>&1 || true
    elif [ -S "/run/user/$svc_uid/bus" ]; then
      runuser -u "$svc" -- env XDG_RUNTIME_DIR="/run/user/$svc_uid" systemctl --user try-restart "$unit" >/dev/null 2>&1 || true
    fi
    say ""
    say "Next: \`sudo $name factory setup\` (or as $svc: \`sudo -iu $svc $name factory setup\`)."
    return 0
  fi
  if [ "$was_running" = 1 ]; then
    say "Beluga was running: it's running again, on the new version."
  fi

  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *)
      say ""
      case ${SHELL:-} in
        */zsh) rc=~/.zshrc ;;
        */bash) rc=~/.bashrc ;;
        *) rc=~/.profile ;;
      esac
      say "$bin_dir isn't on your PATH yet. Add it (then open a new terminal):"
      say "  echo 'export PATH=\"$bin_dir:\$PATH\"' >> $rc"
      ;;
  esac
  if [ "$was_running" = 0 ]; then
    say ""
    say "Next: \`$name setup\` (Claude sign-in, a project, your phone), or \`$name up\` to just start it."
  fi
}

main "$@"
