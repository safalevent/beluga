#!/bin/sh
# Run tests on Linux, here, in Docker (node:24-bookworm): this checkout mounted at /work, its Linux
# node_modules kept in a named volume (installed again only when package-lock.json changes).
#
#   scripts/linux-test.sh                                   your computers' tests, a real headless Beluga's among them (BLG-783)
#   scripts/linux-test.sh tests/some.test.ts tests/other    any vitest files or folders
#   scripts/linux-test.sh --ubuntu                          Get Ready for real on a fresh Ubuntu, a user without sudo (BLG-842)
#   scripts/linux-test.sh --models                          a paired computer's Ollama on this side, Claude Code answering from it (BLG-1532)
#   scripts/linux-test.sh --factory [bundle]               install.sh then `beluga factory setup` on an Ubuntu with systemd (BLG-1650);
#                                                          BELUGA_CHANNEL=pre with a Beluga Pre file: installed beside, as beluga-pre (BLG-1649)
#   scripts/linux-test.sh --factory-e2e                     the whole factory flow for real: guided setup, members with no computers (BLG-1653)
#   scripts/linux-test.sh --ssh                             ssh and scp to a paired computer through Beluga, sshd on 127.0.0.1 only (BLG-1531)
#
# BELUGA_LINUX_VOLUME picks another volume (default beluga-linux-test-nm).
set -eu

cd "$(dirname "$0")/.."
volume="${BELUGA_LINUX_VOLUME:-beluga-linux-test-nm}"

# --ubuntu: Get Ready for real (BLG-842) on a fresh Ubuntu 24.04, as a user without sudo: only git,
# curl and the Node that runs the tests (24, copied in; the project asks for another). Uses the
# node_modules the default run installs (run that once first).
if [ "${1:-}" = "--ubuntu" ]; then
  shift
  [ "$#" -gt 0 ] || set -- tests/machines/ready-real.test.ts
  docker build -q -t beluga-ready-ubuntu - >/dev/null <<'DOCKERFILE'
FROM node:24-bookworm-slim AS node
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
RUN useradd -m kay
DOCKERFILE
  exec docker run --rm \
    -v "$PWD":/work \
    -v "$volume":/work/node_modules:ro \
    -w /work \
    --user kay \
    -e CI=1 \
    -e BELUGA_READY_REAL=1 \
    beluga-ready-ubuntu \
    sh -c 'echo "$(. /etc/os-release && echo "$PRETTY_NAME"), $(id -un) (sudo: $(command -v sudo || echo none)), node $(node -v)"; node node_modules/vitest/vitest.mjs run --configLoader=runner "$@"' sh "$@"
fi

# --factory [bundle]: install.sh then `beluga factory setup` for real (BLG-1650) on a fresh Ubuntu 24.04
# that boots systemd, as root and as `sudo -iu beluga`; then in one without systemd (it says what to do)
# (it says what to do; the root run after it picks up). The bundle: scripts/build-server.mjs --os linux.
if [ "${1:-}" = "--factory" ]; then
  shift
  case $(uname -m) in x86_64 | amd64) arch=x64 ;; *) arch=arm64 ;; esac
  bundle="${1:-server-out/beluga-server-linux-$arch.tar.gz}"
  [ -f "$bundle" ] || { echo "No bundle at $bundle: node scripts/build-server.mjs --os linux --arch $arch --no-web" >&2; exit 1; }
  bundle=$(cd "$(dirname "$bundle")" && pwd)/$(basename "$bundle")
  docker build -q -t beluga-factory-ubuntu - >/dev/null <<'DOCKERFILE'
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus dbus-user-session polkitd sudo ca-certificates git curl && rm -rf /var/lib/apt/lists/*
CMD ["/sbin/init"]
DOCKERFILE
  boxes=""
  trap 'for b in $boxes; do docker rm -f "$b" >/dev/null 2>&1 || true; done' EXIT
  boot() {
    b="beluga-factory-$1-$$"
    boxes="$boxes $b"
    docker run -d --name "$b" --hostname lucebox --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock \
      -v "$bundle":/tmp/beluga.tar.gz:ro -v "$PWD/scripts/install.sh":/tmp/install.sh:ro beluga-factory-ubuntu ${2:+sleep infinity} >/dev/null
    for _ in $(seq 60); do
      [ -z "${2:-}" ] || break
      case $(docker exec "$b" systemctl is-system-running 2>/dev/null) in running | degraded) break ;; esac
      sleep 1
    done
    docker exec "$b" sh /tmp/install.sh /tmp/beluga.tar.gz
  }
  # The service runs, and an invite was printed.
  check() {
    grep -q 'It works once' "$2" || { echo "FAIL ($1): no invite" >&2; exit 1; }
    docker exec "$b" sh -c 'u=$(id -u beluga); runuser -u beluga -- env XDG_RUNTIME_DIR=/run/user/$u systemctl --user is-active beluga.service' | grep -qx active || { echo "FAIL ($1): the service isn't running" >&2; exit 1; }
    echo "PASS ($1): the service runs and an invite was printed"
  }
  log=$(mktemp)

  # BELUGA_CHANNEL=pre: a Beluga Pre file (npm run build:pre), installed as beluga-pre (BLG-1649).
  if [ "${BELUGA_CHANNEL:-}" = "pre" ]; then
    echo "── Beluga Pre: sudo BELUGA_CHANNEL=pre sh install.sh <file>, then sudo beluga-pre factory setup"
    b="beluga-factory-pre-$$"
    boxes="$boxes $b"
    docker run -d --name "$b" --hostname lucebox --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock \
      -v "$bundle":/tmp/beluga-pre.tar.gz:ro -v "$PWD/scripts/install.sh":/tmp/install.sh:ro beluga-factory-ubuntu >/dev/null
    for _ in $(seq 60); do
      case $(docker exec "$b" systemctl is-system-running 2>/dev/null) in running | degraded) break ;; esac
      sleep 1
    done
    docker exec -e BELUGA_CHANNEL=pre "$b" sh /tmp/install.sh /tmp/beluga-pre.tar.gz
    docker exec "$b" beluga-pre factory setup --name Lucebox </dev/null | tee "$log"
    grep -q 'beluga-pre://factory#' "$log" || { echo "FAIL (pre): no beluga-pre:// invite" >&2; exit 1; }
    docker exec "$b" sh -c 'u=$(id -u beluga); test -d /home/beluga/.beluga-pre/server && ! test -e /home/beluga/.beluga && runuser -u beluga -- env XDG_RUNTIME_DIR=/run/user/$u systemctl --user is-active beluga-pre.service' | grep -qx active || { echo "FAIL (pre): beluga-pre.service isn't running from ~/.beluga-pre" >&2; exit 1; }
    echo "PASS (pre): Beluga Pre runs from ~/.beluga-pre as beluga-pre.service, and its invite is beluga-pre://"

    # BLG-1651: an admin sends a newer build; the factory installs it for its own user and restarts on it.
    echo "── Update from the app: a newer Pre build sent over the factory's API"
    newer=$(mktemp -d)
    tar -xzf "$bundle" -C "$newer"
    want="$(cat "$newer/beluga/VERSION" | tr -d '\n')-update-test"
    node -e 'const f=process.argv[1]; const p=JSON.parse(require("fs").readFileSync(f)); p.version=process.argv[2]; require("fs").writeFileSync(f, JSON.stringify(p))' "$newer/beluga/daemon/package.json" "$want"
    printf '%s\n' "$want" > "$newer/beluga/VERSION"
    mkdir -p "$newer/drop/pre-out"
    (cd "$newer" && COPYFILE_DISABLE=1 tar $( [ "$(uname)" = Darwin ] && echo --no-mac-metadata --no-xattrs ) -czf drop/pre-out/beluga-server-pre-linux-$arch.tar.gz beluga)
    cp scripts/install.sh "$newer/drop/pre-out/install.sh"
    docker cp "$newer/drop" "$b":/tmp/drop >/dev/null
    docker cp scripts/factory-update-real.mjs "$b":/tmp/factory-update-real.mjs >/dev/null
    rm -rf "$newer"
    docker exec "$b" chown -R beluga: /tmp/drop
    docker exec "$b" runuser -u beluga -- env HOME=/home/beluga BELUGA_CHANNEL=pre /home/beluga/.beluga-pre/server/node/node /tmp/factory-update-real.mjs /home/beluga/.beluga-pre/server /tmp/drop "$want" || { echo "FAIL (update): it didn't come back on $want" >&2; docker exec "$b" cat /home/beluga/.beluga-pre/factory/update.log >&2 || true; exit 1; }
    docker exec "$b" sh -c 'u=$(id -u beluga); runuser -u beluga -- env XDG_RUNTIME_DIR=/run/user/$u systemctl --user is-active beluga-pre.service' | grep -qx active || { echo "FAIL (update): the service isn't running after it" >&2; exit 1; }
    echo "PASS (update): the factory took the newer build from the API, restarted, and runs $want"
    exit 0
  fi

  echo "── 1. As root: sudo beluga factory setup"
  boot root
  docker exec "$b" beluga factory setup --name Lucebox </dev/null | tee "$log"
  check root "$log"
  echo "── 1b. Again: it picks up and prints a new invite"
  docker exec "$b" beluga factory setup </dev/null | tee "$log"
  check "root, again" "$log"

  echo "── 2. As the service user: sudo -iu beluga beluga factory setup"
  boot sudo-iu
  docker exec "$b" sudo -iu beluga beluga factory setup --name Lucebox </dev/null | tee "$log"
  check "sudo -iu" "$log"

  echo "── 3. In a container without systemd, as the service user: it runs for now and says what to do"
  boot no-systemd sleep
  docker exec "$b" sudo -iu beluga beluga factory setup --name Lucebox </dev/null | tee "$log"
  grep -q 'not as a service' "$log" && grep -q 'What to do: this computer doesn’t run systemd' "$log" && grep -q 'It works once' "$log" || { echo "FAIL (no systemd): it didn't say what to do, or no invite" >&2; exit 1; }
  docker exec "$b" sudo -iu beluga beluga factory setup </dev/null | tee "$log"
  grep -q 'This computer is the factory Lucebox$' "$log" && grep -q 'It works once' "$log" || { echo "FAIL (no systemd, again): it didn't pick up" >&2; exit 1; }
  echo "PASS (no systemd): Beluga runs, it says what to do, and running it again picks up"
  exit 0
fi

# --models: the test's container and an Ollama beside it in the same network namespace, so Ollama is
# on the computer's own 127.0.0.1:11434 (no port published). OLLAMA_TEST_MODEL picks the model (pulled
# once into the beluga-ollama-models volume). Uses the node_modules the default run installs.
if [ "${1:-}" = "--models" ]; then
  shift
  [ "$#" -gt 0 ] || set -- tests/machines/models-real.test.ts
  model="${OLLAMA_TEST_MODEL:-qwen2.5:0.5b}"
  box="beluga-models-test-$$"
  trap 'docker rm -f "$box" "$box-ollama" >/dev/null 2>&1 || true' EXIT
  docker run -d --name "$box" -v "$PWD":/work -v "$volume":/work/node_modules -w /work -e CI=1 -e KLAUD_TEST_SLOTS=1 \
    -e MODELS_REAL_TEST=1 -e OLLAMA_TEST_MODEL="$model" ${BELUGA_TEST_ENV:-} node:24-bookworm sleep infinity >/dev/null
  docker run -d --name "$box-ollama" --network "container:$box" -v beluga-ollama-models:/root/.ollama -e OLLAMA_CONTEXT_LENGTH=32768 ollama/ollama >/dev/null
  until docker exec "$box-ollama" ollama list >/dev/null 2>&1; do sleep 1; done
  docker exec "$box-ollama" ollama pull "$model" >/dev/null
  # LOCAL_AGENTS=1: Codex and OpenCode installed there too, for tests/machines/local-agents-real.test.ts (BLG-1533).
  if [ "${LOCAL_AGENTS:-}" = "1" ]; then
    [ "$1" != tests/machines/models-real.test.ts ] || set -- tests/machines/local-agents-real.test.ts
    docker exec "$box" sh -c 'npm i -g --silent @openai/codex opencode-ai >/dev/null 2>&1 && echo "codex $(codex --version), opencode $(opencode --version)"'
  fi
  docker exec -e LOCAL_AGENTS_REAL_TEST="${LOCAL_AGENTS:-}" "$box" sh -c 'echo "Linux $(uname -r), node $(node -v), Ollama $(curl -s 127.0.0.1:11434/api/version)"; npx vitest run "$@"' sh "$@"
  exit $?
fi

# --ssh: openssh in the container, its sshd on 127.0.0.1 only (no port opened), then the real ssh test.
ssh_setup=':'
if [ "${1:-}" = "--ssh" ]; then
  shift
  [ "$#" -gt 0 ] || set -- tests/machines/ssh-real.test.ts
  ssh_setup='apt-get update -qq >/dev/null && apt-get install -y -qq openssh-server openssh-client >/dev/null && ssh-keygen -A >/dev/null && mkdir -p /run/sshd && /usr/sbin/sshd -o ListenAddress=127.0.0.1 && export SSH_REAL_TEST=1'
fi

# --factory-e2e: the whole factory flow for real (BLG-1653): `beluga factory setup` makes this container
# a headless factory (no systemd: Beluga runs in the background), a fake OpenAI-compatible model server
# on its loopback, and members with no computers of their own driving it.
e2e_env=''
if [ "${1:-}" = "--factory-e2e" ]; then
  shift
  [ "$#" -gt 0 ] || set -- tests/factory-e2e-real.test.ts
  e2e_env='FACTORY_E2E_REAL=1'
fi

[ "$#" -gt 0 ] || set -- tests/machines/ tests/machines- tests/machine-

exec docker run --rm \
  -v "$PWD":/work \
  -v "$volume":/work/node_modules \
  -w /work \
  -e CI=1 \
  -e KLAUD_TEST_SLOTS=1 \
  -e SSH_SETUP="$ssh_setup" \
  -e FACTORY_E2E_REAL="${e2e_env#FACTORY_E2E_REAL=}" \
  node:24-bookworm \
  sh -c '
    set -e
    eval "$SSH_SETUP"
    want=$(sha256sum package-lock.json | cut -c1-64)
    if [ "$(cat node_modules/.lock-sha 2>/dev/null)" != "$want" ]; then
      echo "Installing Linux node_modules (once per package-lock.json)…"
      find node_modules -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
      npm ci --no-audit --no-fund --loglevel=error
      echo "$want" > node_modules/.lock-sha
    fi
    # The patch can change while package-lock.json does not: applied to the volume each time (once each).
    node scripts/patch-hyperdht.mjs
    echo "Linux $(uname -r), node $(node -v)"
    npx vitest run "$@"
  ' sh "$@"
