#!/usr/bin/env bash
# Run on the Linux runner host as administrator. Pass the server's private data directory
# and any other private directories (for example separate backups and project workspaces).
set -euo pipefail

if [[ $# -lt 1 || $(id -u) != 0 ]]; then
  echo 'Usage (root): runner-account.sh SERVER_DATA_DIR [OTHER_PRIVATE_DIR ...]' >&2
  exit 2
fi

account=runlane-runner
home=/var/lib/runlane-runner
policy=/etc/runlane
protected=()
for path; do
  resolved=$(realpath -e -- "$path")
  [[ -d $resolved && $resolved != / && $resolved != *$'\n'* ]]
  protected+=("$resolved")
done
[[ ! -L $policy ]]
if [[ -f $policy/runner-account ]]; then
  [[ ! -L $policy/runner-account && $(stat -c '%u' -- "$policy/runner-account") = 0 ]]
  while IFS= read -r path; do
    if [[ -d $path ]]; then
      resolved=$(realpath -e -- "$path")
      [[ $resolved != / && $resolved != *$'\n'* ]]
      if ! printf '%s\n' "${protected[@]}" | grep -Fxq -- "$resolved"; then
        protected+=("$resolved")
      fi
    fi
  done < <(tail -n +2 "$policy/runner-account")
fi

if ! id "$account" >/dev/null 2>&1; then
  useradd --system --user-group --create-home --home-dir "$home" --shell /bin/bash "$account"
fi
uid=$(id -u "$account")
gid=$(id -g "$account")
[[ $uid != 0 && $(id -G "$account") = "$gid" ]]
[[ $(getent passwd "$account" | cut -d: -f6) = "$home" && ! -L $home ]]
[[ $(stat -c '%u' -- "$home") = "$uid" ]]
if command -v sudo >/dev/null && sudo -n -l -U "$account" >/dev/null 2>&1; then
  echo 'The runner account has sudo privileges.' >&2
  exit 1
fi
chmod 0700 -- "$home"
for path in "${protected[@]}"; do
  case "$path/" in "$home/"*) echo 'Private data cannot reside in the runner home.' >&2; exit 1;; esac
  if runuser -u "$account" -- test -r "$path" || runuser -u "$account" -- test -x "$path"; then
    echo "The runner can access $path. Protect the directory or use a separate worker host." >&2
    exit 1
  fi
done
for socket in /run/docker.sock /run/podman.sock; do
  if runuser -u "$account" -- test -w "$socket"; then
    echo "The runner can access $socket." >&2
    exit 1
  fi
done
[[ ! -L $home/projects && ! -L $policy ]]
runuser -u "$account" -- mkdir -m 0700 -p -- "$home/projects"
install -d -m 0755 -o root -g root -- "$policy"
loginctl enable-linger "$account"
systemctl start "user@$uid.service"
temporary=$(mktemp "$policy/.runner-account.XXXXXXXX")
trap 'rm -f -- "$temporary"' EXIT
{
  printf '%s:%s:%s\n' "$uid" "$gid" "$home"
  printf '%s\n' "${protected[@]}"
} > "$temporary"
chmod 0644 "$temporary"
mv -T -- "$temporary" "$policy/runner-account"
printf 'Runlane Runner: HOME=%s XDG_RUNTIME_DIR=/run/user/%s\n' "$home" "$uid"
