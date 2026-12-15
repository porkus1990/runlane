#!/usr/bin/env bash
# Only use an archive from a trusted source on an isolated recovery host.
set -euo pipefail
umask 077
archive=$(realpath "${1:?Supply encrypted archive}")
target=$(realpath -m "${2:?Supply a new recovery directory}")
[[ ! -e $target && ! -L $target ]] || exit 2
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
gpg --batch --decrypt "$archive" > "$work/snapshot.tgz"
mkdir "$work/files"
tar -xzf "$work/snapshot.tgz" --no-same-owner --no-same-permissions -C "$work/files"
[[ ! -e "$work/files/master.key" ]]
mkdir -m 700 "$target"
WERKBANK_DATA="$target" node apps/server/src/main.ts restore --require-key "$work/files"
