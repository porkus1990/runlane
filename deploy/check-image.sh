#!/bin/sh
# Run from the repository root. Flags: docker build/run/exec/image inspect/rm --help.
set -eu

image=runlane:wer-21
flock /tmp/flutter-build.lock docker build -t "$image" .
id=$(docker image inspect --format '{{.Id}}' "$image")
docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Size}} Bytes' "$id"

# Keep the default user, entrypoint and anonymous data volume. Never print setup logs.
container=$(docker run --network none -d "$id")
trap 'docker rm -fv "$container" >/dev/null' EXIT

# Resolve the optional glibc package from the SDK in pnpm's dependency tree.
# The native CLI documents --version in its --help output.
docker exec "$container" node -e '
  const { realpathSync, statSync } = require("node:fs");
  const { join } = require("node:path");
  const { execFileSync } = require("node:child_process");
  const sdk = realpathSync("apps/server/node_modules/@anthropic-ai/claude-agent-sdk");
  const binary = join(sdk, "..", "claude-agent-sdk-linux-" + process.arch, "claude");
  console.log(binary, statSync(binary).size, "Bytes");
  execFileSync(binary, ["--version"], { stdio: "inherit" });
'

# Check the actual HTTP response, including the database probe in modules/health.ts.
docker exec "$container" node --input-type=module -e '
  import { setTimeout as sleep } from "node:timers/promises";
  const url = "http://127.0.0.1:" + (process.env.RUNLANE_PORT||process.env.WERKBANK_PORT) + "/health";
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      const body = await response.json();
      if (response.status === 200 && body.status === "ok") {
        console.log("/health", response.status, JSON.stringify(body));
        process.exit(0);
      }
    } catch {}
    await sleep(1000);
  }
  throw new Error("/health hat keinen erfolgreichen Status gemeldet");
'
