#!/bin/sh
set -eu
usage() { echo "Usage: $0 --source BACKUP_DIR --data DATA_DIR" >&2; exit 2; }
source= data=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --source) [ "$#" -ge 2 ] || usage; source=$2; shift 2 ;;
    --data) [ "$#" -ge 2 ] || usage; data=$2; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$source" ] && [ -n "$data" ] || usage
case "$source" in /*) ;; *) echo 'BACKUP_DIR must be absolute' >&2; exit 2 ;; esac
case "$data" in /*) ;; *) echo 'DATA_DIR must be absolute' >&2; exit 2 ;; esac
[ "$source" != "$data" ] || { echo 'source and data must differ' >&2; exit 2; }
[ -d "$source" ] || { echo "backup not found: $source" >&2; exit 1; }
[ -f "$source/manifest.json" ] || { echo 'backup manifest missing' >&2; exit 1; }
[ -f "$source/runlane.db" ] || [ -f "$source/werkbank.db" ] || { echo 'backup database missing' >&2; exit 1; }
repo=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
RUNLANE_DATA="$data" node "$repo/apps/server/src/main.ts" restore "$source"
