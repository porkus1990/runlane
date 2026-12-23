#!/bin/sh
set -eu
usage() { echo "Usage: $0 --from IMAGE --to IMAGE --data DATA_DIR --backup BACKUP_DIR [--apply]" >&2; exit 2; }
from= to= data= backup= apply=no
while [ "$#" -gt 0 ]; do
  case "$1" in
    --from) [ "$#" -ge 2 ] || usage; from=$2; shift 2 ;;
    --to) [ "$#" -ge 2 ] || usage; to=$2; shift 2 ;;
    --data) [ "$#" -ge 2 ] || usage; data=$2; shift 2 ;;
    --backup) [ "$#" -ge 2 ] || usage; backup=$2; shift 2 ;;
    --apply) apply=yes; shift ;;
    *) usage ;;
  esac
done
[ -n "$from" ] && [ -n "$to" ] && [ -n "$data" ] && [ -n "$backup" ] || usage
case "$data:$backup" in /*:/*) ;; *) echo 'data and backup paths must be absolute' >&2; exit 2 ;; esac
[ "$data" != "$backup" ] || { echo 'data and backup paths must differ' >&2; exit 2; }
[ -d "$data" ] || { echo 'data directory must already exist' >&2; exit 1; }
[ -f "$data/.alpha-test-data" ] || { echo 'refusing unmarked data; use a disposable test copy' >&2; exit 1; }
repo=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
if [ "$apply" != yes ]; then
  echo "PLAN: stop server; backup $data to $backup; verify candidate $to; smoke-test; retain $from for rollback"
  exit 0
fi
[ "${RUNLANE_ALPHA_ALLOW_APPLY:-${WERKBANK_ALPHA_ALLOW_APPLY:-}}" = 1 ] || { echo 'apply requires RUNLANE_ALPHA_ALLOW_APPLY=1' >&2; exit 2; }
mkdir -p "$backup"
RUNLANE_DATA="$data" node "$repo/apps/server/src/main.ts" backup --out "$backup"
echo "BACKUP_CREATED=$backup"
echo "CANDIDATE=$to"
echo "ROLLBACK_IMAGE=$from"
