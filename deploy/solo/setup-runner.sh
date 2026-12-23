#!/bin/bash
# Invoked after OS consent by the Solo launcher. Only the dedicated account runs the bundle.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

if [[ $# -lt 4 || $# -gt 5 || $(id -u) != 0 || ! $1 =~ ^http://127\.0\.0\.1:[0-9]{1,5}$ ]]; then
  echo 'Open the Runlane runner setup launcher to install a local runner.' >&2
  exit 2
fi
pair=()
if [[ $# = 5 ]]; then
  [[ $5 = --re-pair ]]
  pair+=(--re-pair)
fi
server=$1
private=$(cd -P -- "$2" && pwd -P)
node=$3
program=$4
[[ ( -f $private/runlane.db || -f $private/werkbank.db ) && -f $node && -f $program && $private != / && $private != *$'\n'* ]]
directory=$(cd -P -- "$(dirname -- "$0")" && pwd -P)
install_program() {
  local destination=$1 temporary
  [[ ! -L $destination ]]
  install -d -o root -m 0755 "$destination"
  temporary=$(mktemp -d "$destination/.setup.XXXXXXXX")
  install -m 0755 "$node" "$temporary/node"
  install -m 0644 "$program" "$temporary/runlane-runner.mjs"
  mv -f "$temporary/node" "$temporary/runlane-runner.mjs" "$destination/"
  rmdir "$temporary"
}

if [[ $(uname -s) = Linux ]]; then
  if ! [[ -d /run/systemd/system ]]; then
    echo 'Start this Linux distribution with systemd. WSL requires systemd enabled in /etc/wsl.conf.' >&2
    exit 1
  fi
  if [[ $(cat /proc/sys/kernel/osrelease) =~ [Mm]icrosoft ]] &&
    { compgen -G '/proc/sys/fs/binfmt_misc/WSLInterop*' >/dev/null ||
      grep -Eq '(^|[ ,])drvfs([ ,]|$)|aname=drvfs' /proc/mounts; }; then
    echo 'For an isolated WSL runner, disable Windows interop and Windows drive mounts, then restart WSL.' >&2
    exit 1
  fi
  /bin/bash "$directory/../enterprise/runner-account.sh" "$private"
  install_program /opt/runlane-runner
  uid=$(id -u runlane-runner)
  exec runuser -u runlane-runner -- env -i HOME=/var/lib/runlane-runner USER=runlane-runner \
    PATH=/usr/local/bin:/usr/bin:/bin TERM="${TERM:-dumb}" XDG_RUNTIME_DIR="/run/user/$uid" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
    /opt/runlane-runner/node /opt/runlane-runner/runlane-runner.mjs runner install --server "$server" ${pair[@]+"${pair[@]}"}
fi

[[ $(uname -s) = Darwin ]]
account=_runlane_runner
home=/private/var/lib/runlane-runner
destination=/Library/RunlaneRunner
policy=/etc/runlane
[[ ! -L $home && ! -L $policy ]]

if ! id "$account" >/dev/null 2>&1; then
  uid=
  for candidate in {451..499}; do
    if [[ -z $(dscl . -search /Users UniqueID "$candidate") &&
      -z $(dscl . -search /Groups PrimaryGroupID "$candidate") ]]; then
      uid=$candidate
      break
    fi
  done
  [[ -n $uid ]] || { echo 'No free ID for a macOS service account.' >&2; exit 1; }
  dscl . -create "/Groups/$account" PrimaryGroupID "$uid"
  dscl . -create "/Users/$account" UniqueID "$uid"
  dscl . -create "/Users/$account" PrimaryGroupID "$uid"
  dscl . -create "/Users/$account" NFSHomeDirectory "$home"
  dscl . -create "/Users/$account" UserShell /usr/bin/false
  dscl . -create "/Users/$account" IsHidden 1
  dscl . -create "/Users/$account" Password '*'
fi
uid=$(id -u "$account")
gid=$(id -g "$account")
[[ $uid = "$gid" && $uid -ge 451 && $uid -le 499 ]]
[[ $(dscl . -read "/Users/$account" NFSHomeDirectory) = "NFSHomeDirectory: $home" ]]
[[ $(dscl . -read "/Users/$account" UserShell) = 'UserShell: /usr/bin/false' ]]
if sudo -n -l -U "$account" >/dev/null 2>&1 ||
  sudo -n -u "$account" /bin/test -r "$private" ||
  sudo -n -u "$account" /bin/test -x "$private"; then
  echo 'Runner account can access private data or has administrative permissions.' >&2
  exit 1
fi
install -d -o "$uid" -g "$gid" -m 0700 "$home"
[[ ! -L $home/projects ]]
sudo -n -u "$account" /bin/mkdir -m 0700 -p "$home/projects"
install -d -o root -g wheel -m 0755 "$policy"
marker=$(mktemp "$policy/.runner-account.XXXXXXXX")
trap 'rm -f -- "$marker" "${plist:-}"' EXIT
printf '%s:%s:%s\n%s\n' "$uid" "$gid" "$home" "$private" > "$marker"
if [[ -f $policy/runner-account ]]; then
  [[ ! -L $policy/runner-account && $(stat -f '%u' "$policy/runner-account") = 0 ]]
  while IFS= read -r path; do
    if [[ -d $path && $path != "$private" ]]; then printf '%s\n' "$path" >> "$marker"; fi
  done < <(tail -n +2 "$policy/runner-account")
fi
chmod 0644 "$marker"
mv -f "$marker" "$policy/runner-account"
install_program "$destination"
runner_path=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
sudo -n -u "$account" env -i HOME="$home" USER="$account" PATH="$runner_path" \
  "$destination/node" "$destination/runlane-runner.mjs" runner install --desktop-service --server "$server" ${pair[@]+"${pair[@]}"}

label=org.runlane.runner
launchctl bootout "system/$label" 2>/dev/null || true
plist=$(mktemp "/Library/LaunchDaemons/.$label.XXXXXXXX")
# Every argument is a fixed path or the validated loopback origin above.
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>UserName</key><string>$account</string>
  <key>GroupName</key><string>$account</string>
  <key>ProgramArguments</key><array>
    <string>$destination/node</string><string>$destination/runlane-runner.mjs</string>
    <string>runner</string><string>--server</string><string>$server</string>
    <string>--credential-file</string><string>$home/.config/runlane-runner/credential</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>$home</string><key>PATH</key><string>$runner_path</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>Umask</key><integer>63</integer>
</dict></plist>
EOF
plutil -lint "$plist"
chown root:wheel "$plist"
chmod 0644 "$plist"
mv -f "$plist" "/Library/LaunchDaemons/$label.plist"
launchctl bootstrap system "/Library/LaunchDaemons/$label.plist"
