#!/bin/sh
# Entrypoint wrapper of the example agent image (Dockerfile.worker-agent.example).
# Copies the agent credentials file that worker.sh mounted read-only (RUNLANE_WORKER_AGENT_AUTH_FILE) into the
# agent's home on the tmpfs, so the agent can refresh a login, and then starts the worker. The content is never
# in an environment variable. The home is a tmpfs: the copy disappears with the container.
set -eu
src=${RUNLANE_AGENT_AUTH_FILE:-}
if [ -n "$src" ]; then
  if [ ! -r "$src" ]; then echo 'agent credentials file is not readable' >&2; exit 2; fi
  umask 077
  # Claude Code on Linux keeps its login in ~/.claude/.credentials.json (mode 0600),
  # https://code.claude.com/docs/en/authentication#credential-management
  dest=${RUNLANE_AGENT_AUTH_DEST:-${HOME:?}/.claude/.credentials.json}
  mkdir -p "$(dirname "$dest")"
  cp "$src" "$dest"
fi
unset RUNLANE_AGENT_AUTH_FILE RUNLANE_AGENT_AUTH_DEST
exec "$@"
