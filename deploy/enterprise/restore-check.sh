#!/usr/bin/env bash
# Only use an archive from a trusted source on an isolated recovery host.
set -euo pipefail
umask 077
# The signature `<archive>.sig` must be valid and made by RUNLANE_VERIFY_KEY (expected fingerprint)
# before anything is decrypted.
archive=$(realpath "${1:?Supply encrypted archive}")
: "${RUNLANE_VERIFY_KEY:?Set the fingerprint of the expected signing key}"
[[ $RUNLANE_VERIFY_KEY =~ ^[[:xdigit:]]{40,64}$ && -f $archive.sig ]] || exit 2
target=$(realpath -m "${2:?Supply a new recovery directory}")
[[ ! -e $target && ! -L $target ]] || exit 2
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
status=$(gpg --batch --status-fd 1 --verify "$archive.sig" "$archive" 2>/dev/null) || { echo 'Signature check failed.' >&2; exit 3; }
# VALIDSIG <signing fingerprint> ... <primary fingerprint>; either may be the expected one.
expected=${RUNLANE_VERIFY_KEY^^}
signed=$(awk -v key="$expected" '$2=="VALIDSIG" && (toupper($3)==key || toupper($NF)==key){print "ok"; exit}' <<<"$status")
[[ $signed == ok ]] || { echo 'Archive is not signed by the expected key.' >&2; exit 3; }
gpg --batch --decrypt "$archive" > "$work/snapshot.tgz"
mkdir "$work/files"
tar -xzf "$work/snapshot.tgz" --no-same-owner --no-same-permissions -C "$work/files"
[[ ! -e "$work/files/master.key" ]]
mkdir -m 700 "$target"
RUNLANE_DATA="$target" node apps/server/src/main.ts restore --require-key "$work/files"
