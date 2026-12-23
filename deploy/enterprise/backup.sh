#!/usr/bin/env bash
# Use a public encryption key on the server. Keep the private key and vault key elsewhere.
# The archive is signed (detached signature `<archive>.sig`) with RUNLANE_SIGNING_KEY, the
# fingerprint of a dedicated signing key; restore-check.sh refuses an archive without a valid one.
set -euo pipefail
umask 077
: "${RUNLANE_RECIPIENT:?Set the validated GPG fingerprint}"
: "${RUNLANE_ARCHIVE:?Set the external archive directory}"
: "${RUNLANE_SIGNING_KEY:?Set the fingerprint of the signing key}"
[[ $RUNLANE_RECIPIENT =~ ^[[:xdigit:]]{40,64}$ && $RUNLANE_SIGNING_KEY =~ ^[[:xdigit:]]{40,64}$ && -d $RUNLANE_ARCHIVE ]] || exit 2
RUNLANE_ARCHIVE=$(realpath "$RUNLANE_ARCHIVE")
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
output=$(mktemp "$RUNLANE_ARCHIVE/.runlane.XXXXXXXX")
trap 'rm -rf -- "$work"; rm -f -- "$output" "$output.sig"' EXIT
node apps/server/src/main.ts backup --out "$work"
snapshots=("$work"/manual-*)
[[ ${#snapshots[@]} == 1 && -f ${snapshots[0]}/manifest.json && ! -e ${snapshots[0]}/master.key ]]
tar -C "${snapshots[0]}" -czf - . | gpg --batch --trust-model always --recipient "$RUNLANE_RECIPIENT" --encrypt > "$output"
destination="$RUNLANE_ARCHIVE/$(basename "${snapshots[0]}").tar.gz.gpg"
gpg --batch --local-user "$RUNLANE_SIGNING_KEY" --detach-sign --output "$output.sig" "$output"
ln "$output.sig" "$destination.sig"
ln "$output" "$destination"
printf '%s\n' "$destination"
