#!/bin/sh
# A disposable Compose installation with a project-scoped image and volume.
set -eu
umask 077
root=$(git rev-parse --show-toplevel)
cd "$root"
temp=$(mktemp -d)
project=werkbank-alpha-$(basename "$temp" | tr '[:upper:]' '[:lower:]' | tr -cd '[:alnum:]')
compose() {
  docker compose --env-file /dev/null --project-name "$project" -f "$temp/compose.yml" "$@"
}
cleanup() {
  compose down --volumes --rmi local >/dev/null 2>&1 || true
  python3 -c 'from pathlib import Path; import sys; p=Path(sys.argv[1]); (p/"compose.yml").unlink(missing_ok=True); p.rmdir()' "$temp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cat >"$temp/compose.yml" <<YAML
services:
  werkbank:
    build: "$root"
    ports:
      - "127.0.0.1::4317"
    environment:
      WERKBANK_EMBEDDED_RUNNER: "0"
      WERKBANK_BACKUP: "0"
      WERKBANK_OWNER_EMAIL: owner@example.org
      WERKBANK_OWNER_PASSWORD: alpha-isolated-test-only
    volumes:
      - alpha_data:/data
volumes:
  alpha_data:
YAML
started=$(date +%s)
flock /tmp/flutter-build.lock docker compose --env-file /dev/null --project-name "$project" -f "$temp/compose.yml" build
echo "Build seconds $(( $(date +%s) - started ))"
start() {
  started=$(date +%s)
  compose up --wait --wait-timeout 120 --detach --force-recreate
  endpoint=$(compose port werkbank 4317)
  case "$endpoint" in 127.0.0.1:*) ;; *) exit 1 ;; esac
  curl --fail --silent --show-error "http://$endpoint/health" | node -e     'let s=""; process.stdin.on("data", c=>s+=c); process.stdin.on("end",()=>{if(JSON.parse(s).status!=="ok")process.exitCode=1})'
  curl --fail --silent --show-error -H 'Accept: text/html' "http://$endpoint/" >/dev/null
  echo "Healthy after $(( $(date +%s) - started )) seconds"
}
start
compose exec -T werkbank sh -ec 'test "$(id -u)" -ne 0; git --version; echo retained >/data/alpha-smoke'
start
compose exec -T werkbank sh -ec 'test "$(cat /data/alpha-smoke)" = retained'
