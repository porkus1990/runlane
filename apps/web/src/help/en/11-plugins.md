# Writing plugins

A plugin is a folder with `runlane.plugin.json` and usually an MCP server. It gives agents new tools. The full guide is in `docs/en/plugins.md` in the repository.

## Getting started

```bash
pnpm plugin new my-plugin
pnpm install
```

This copies `plugins/_template` to the new plugin folder. In [Settings](/settings) → "Plugins" it appears as "Not installed": install, check the permissions, enable. If the manifest changes, you have to confirm again.

Other sources: a local folder (absolute path on the server), an npm package with an exact version or a Git repository with a commit ID. Installation runs no install scripts.

## Tools and effect

Each tool has an effect in the manifest: `read` (reads), `internal` (changes internally) or `external` (acts outside, needs an [approval](/help/freigaben)). What is not named counts as `external`.

A run only sees the tools listed on the card under "Tools" (for example `my-plugin.hello`).

## Release per project

If members other than the owner work in a project, tools that use a connection (for example Gmail) are blocked there until the owner releases them: on the board under "Settings" → "Plugin release", per tool and connection. Without a release the run starts without these tools and names the reason in its log.

## Limits

- Own card types from manifests cannot be selected in the card form yet.
- Permissions in the manifest are information, they are not enforced.
- Plugin interfaces are a single script in an isolated frame without network access.

To switch off, choose "Disable" under Settings → Plugins. Remove connections you no longer need separately.
