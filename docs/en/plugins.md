# Developing plugins

[Deutsch and full contract](../PLUGINS.md) · [Security](security.md)

From a Runlane checkout, create a sample plugin and install dependencies:

```sh
pnpm plugin new example-plugin
pnpm install
```

Review the generated `werkbank.plugin.json` and MCP tool definitions. Check [the manifest and lifecycle contract](../PLUGINS.md) for supported fields, tool effects, secrets and UI isolation. Declare each tool's effect as `read`, `internal` or `external`. An undeclared tool defaults to external. A permission declaration describes plugin behavior and is not an operating-system sandbox.

Open Settings → Plugins to install, review and enable your plugin. Add only the tools your card needs. Test with synthetic data before using real connections. Disable the plugin to stop using it and remove connections you no longer need.
