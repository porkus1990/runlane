# Developing plugins

[Deutsch and full contract](../PLUGINS.md) · [Security](security.md)

From a Runlane checkout, create a sample plugin and install dependencies:

```sh
pnpm plugin new example-plugin
pnpm install
```

Review the generated `runlane.plugin.json` and MCP tool definitions. Check [the manifest and lifecycle contract](../PLUGINS.md) for supported fields, tool effects, secrets and UI isolation. Declare each tool's effect as `read`, `internal` or `external`. An undeclared tool defaults to external. A permission declaration is a request made by the plugin; it is shown as "requested, not technically enforced" and is not an operating-system sandbox.

A plugin server starts with a clean environment: only `PATH`, `LANG`, `LC_*`, `TZ`, `NODE_ENV`, `NODE_NO_WARNINGS` and the variables its manifest lists, never server variables (`RUNLANE_*`, keys, tokens, proxy credentials). `HOME` and `TMPDIR` point to a private folder `<data>/plugins/<id>/work` (mode 0700). A SHA-256 checksum of the plugin folder (sorted paths and contents, no timestamps, symlinks not followed) is stored at installation and checked at every start; if the code changed, the plugin does not start until the owner chooses "Confirm change" (audit event `plugin.changed`). Built-in plugins are excluded. The owner can restrict allowed sources under Settings → Plugins (npm names or `@scope/*`, Git hosts, local folders; `PUT /api/plugins/sources`); without a list every source is allowed and the diagnostics say so. Local folders are stored in canonical form and may not lie inside the data directory. Plugins still run as child processes of the server with the same operating-system rights, without a container.

Open Settings → Plugins to install, review and enable your plugin. Add only the tools your card needs. Test with synthetic data before using real connections. Disable the plugin to stop using it and remove connections you no longer need.

## Sync connectors

A plugin can ship one or more **sync connectors** that Runlane uses to mirror boards of another system (contract:
[sync contract](sync/contract.md)). Third-party connectors always run as a plugin, never in the server process.

**Manifest.** The capability is the `sync` section plus the permission `sync` in `permissions` (the manifest is
invalid without it). Each connector gives name, version and capabilities (`pull` is mandatory):

```json
{
  "mcp": { "command": "node", "args": ["./src/mcp.ts"] },
  "permissions": ["sync", "network:boards.example.invalid"],
  "sync": { "connectors": [
    { "name": "example-board", "version": "0.1.0", "capabilities": ["pull", "push", "comments"] }
  ] }
}
```

The server must be a `command` server (not `url`). Changing the `sync` section changes the manifest checksum, so the
plugin does not start again until the owner confirms the change (as with every manifest change). A plugin without
`sync` never receives a connector call.

**Writing a connector.** `defineConnector` from `@runlane/plugin-sdk` (which also re-exports the contract of
`@runlane/sync-sdk`) returns the factory; `servePlugin({ ..., connectors: { '<name>': factory } })` serves it.
`plugins/_template/src/example-connector.ts` shows everything against an invented system. A connector sees only its
`ConnectorContext`: `fetch`, `credentials`, `logger`, `now`, `signal`.

**How a call runs.** The server starts the plugin process per call (clean environment, private working folder, see
above) and sends `describe`, `listBoards`, `pull`, `push`, `addComment` or `verifyWebhook` through three internal MCP
tools (`runlane_sync_start`, `_resume`, `_abort`; not in the manifest, invisible to agents). The plugin needs no
network access of its own: every HTTP request of the connector goes to the server as an event, which runs it with
its pinned fetcher and returns the answer (response body as UTF-8 text, at most 4 MiB; request body at most 1 MiB; at
most 200 requests per call; redirects are not followed but handed to the connector). Only hosts named in the manifest
as `network:<host>` (also `network:*.example.org` or `network:*`) and confirmed by the owner are allowed; other
requests fail inside the connector as a network error. The credentials of the chosen connection are passed as an
opaque value for that one call only and are not stored.

**Checking answers.** Everything the plugin returns is untrusted: the server checks size (result at most 8 MiB), time
limit (default 60 s per call; an abort stops the process) and the Zod schemas of the contract. Violations end as a
`PluginBridgeError` (a `SyncError` with a fixed `code`): `plugin_response_invalid`, `plugin_response_too_large`,
`plugin_timeout`, `plugin_unavailable`, `plugin_protocol_error`, `plugin_fetch_limit`. Errors of the connector keep
their class; texts are scrubbed of credentials and unexpected errors become a fixed text.

**Registry.** `apps/server/src/sync/registry.ts` lists built-in and plugin connectors together
(`syncRegistry(app.ctx).list()`; key `<name>` or `<plugin>.<name>`). Only enabled plugins with an unchanged manifest
appear. Built-in connectors register with `registerBuiltin`.

**Testing.** `pnpm plugin test-connector plugins/<id>` runs the plugin's `src/connector.test.ts`, which calls
`runConnectorContract` against a test double of the system (template: `example-system.ts`) and uses
`connectorManifestProblems` to check that the connector reports exactly what the manifest says. The folder must be
under `plugins/`.

Limits: the plugin process runs without a container with the server's rights, so it technically still has network
access; the restriction to confirmed hosts applies to the intended route through `ctx.fetch` and is not a sandbox. The
plugin sees the credentials in clear text while the call runs.

## Renamed manifest and bridge

The manifest file is `runlane.plugin.json` and its version-range field is `runlane`. The old names `runlane.plugin.json` and `runlane` are still read (the new ones win) and the plugin host logs a warning. In plugin UIs `window.runlane` is the bridge; `window.runlane` stays as an alias for at least two minor versions. See [Rename and transition](rename.md).
