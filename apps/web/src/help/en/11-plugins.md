# Plugins

A plugin uses a `werkbank.plugin.json` manifest and usually an MCP server. From the repository, `pnpm plugin new example-plugin` creates a template. In [Settings](/settings) → Plugins, install, review and enable it. A changed manifest requires another review. Other supported sources include absolute local paths, pinned npm versions and Git repositories pinned to a commit. Installation scripts are disabled.

The manifest describes tools as `read`, `internal` or `external`. An unclassified tool is treated as external. A card sees only tools allowed on it. [Approval settings](/help/freigaben) control whether a tool call prompts for approval. The manifest's permission list is descriptive. The plugin process has its user's privileges. Enable only trusted code.

Custom plugin card types are not yet selectable. Plugin view scripts run in an isolated frame. To stop using a plugin, disable it in Settings. Disable connected credentials separately when you no longer need them.
