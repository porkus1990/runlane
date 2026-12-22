#!/usr/bin/env bash
# Run from the checkout. Use a locally available, trusted Debian-based server image.
# No host filesystems, Docker socket or network are attached to the disposable container.
set -euo pipefail
: "${1:?Usage: check-runner-isolation.sh LOCAL_SERVER_IMAGE}"
tar -cf - apps/runner/src/account.ts apps/runner/dist/werkbank-runner.mjs |
  docker run --rm --pull=never --network none --user 0:0 --entrypoint /bin/bash -i "$1" -ec '
    cd /tmp
    tar -xf -
    chmod 0755 apps apps/runner apps/runner/{dist,src}
    chmod 0644 apps/runner/src/account.ts apps/runner/dist/werkbank-runner.mjs
    useradd --system --user-group --create-home --home-dir /var/lib/runlane-runner runlane-runner
    home=/var/lib/runlane-runner
    chmod 0700 "$home"
    install -d -m 0700 -o runlane-runner -g runlane-runner "$home/projects"
    install -d -m 0700 /tmp/private /tmp/other-project
    touch /tmp/private/werkbank.db /tmp/private/master.key /tmp/other-project/data /run/docker.sock
    chmod 0600 /run/docker.sock
    install -d -m 0755 /etc/runlane
    echo "$(id -u runlane-runner):$(id -g runlane-runner):$home" > /etc/runlane/runner-account
    printf "%s\n" /tmp/private /tmp/other-project >> /etc/runlane/runner-account
    chmod 0644 /etc/runlane/runner-account
    for target in /tmp/private/master.key /tmp/private/werkbank.db /tmp/other-project/data /run/docker.sock; do
      if runuser -u runlane-runner -- test -r "$target" || runuser -u runlane-runner -- test -w "$target"; then
        echo "Unexpected access to $target" >&2
        exit 1
      fi
    done
    runuser -u runlane-runner -- test -w "$home/projects"
    check() {
      runuser -u runlane-runner -- node --input-type=module -e "import { runnerAccount } from \"./apps/runner/src/account.ts\";runnerAccount(process.env.HOME)"
    }
    check
    runuser -u runlane-runner -- node apps/runner/dist/werkbank-runner.mjs runner install --help
    chmod 0755 /tmp/private
    if check 2>/dev/null; then echo "Unsafe account accepted" >&2; exit 1; fi
    chmod 0700 /tmp/private
    chmod 0666 /run/docker.sock
    if check 2>/dev/null; then echo "Writable socket accepted" >&2; exit 1; fi
    echo "Runner isolation probe passed"
  '
