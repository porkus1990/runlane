# Importing and creating projects

In [Import](/import), select repositories from a GitHub connection, paste GitHub repository names or URLs, or browse a runner's local folders. Local browsing needs `WERKBANK_PROJECTS_ROOT`. Group repositories into projects and preview the proposed cards, columns and setup commands. Starting analysis uses a read-only agent run for each repository and can incur costs. Import creates or adds to boards without starting their cards automatically. You can discard a pending import in the import screen.

A New project card asks the agent for a plan. After your [approval](/approvals), Runlane can create a remote repository and a board, then run the implementation. Creating a GitHub repository requires Administration write access. The workflow is unverified with real providers. On the runner, project folders and optional post-run scripts are configured in `~/.config/werkbank/hooks.json`. Review all commands before enabling them.

GitHub issue synchronization can create cards and, in two-way mode, synchronize linked titles, descriptions, states and comments. A Runlane comment can become public on GitHub. Set the board's Issues mode to Off to disable it. When enabled in [Settings](/settings), the Personal Cockpit plugin can preview and import board JSON. Disable that plugin to remove its importer.
