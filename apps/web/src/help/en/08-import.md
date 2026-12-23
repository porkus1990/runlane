# Importing and creating projects

## Importing existing repositories

In [Import](/import) you choose the source:

- **GitHub account:** select repositories of your GitHub connection.
- **Paste a list:** one `owner/name` or GitHub address per line.
- **Local folders:** a runner searches its `RUNLANE_PROJECTS_ROOT` (two levels). Without this variable there is nothing to find.

Then you group them (one group becomes one project) and start the analysis. One agent runs per repository, **read-only**, with a small model. This costs money or quota (at most 1 USD and 15 minutes per repository).

In the preview you change names, columns and cards including their type (Code, Research, Action). Runlane suggests Code as soon as a task needs the repository. Test and setup commands are only taken over if you tick them, because the runner executes them on its machine. Imported cards land in "Ideen" and never start by themselves. A repeated import only adds what is new.

The whole flow has not been tried with real GitHub and a real analysis yet.

## New project from a card

A card of type "New project" lets an agent write a plan first. After your [approval](/help/freigaben) Runlane creates the repository and the board; then a Code run builds the skeleton. The token needs "Administration: Read and write" for this. An existing repository is never taken over. Not tried with a real provider yet.

Cloning and follow-up commands are set up on the runner in `~/.config/runlane/hooks.json` (restart the runner after changes):

```json
{
  "projects_root": "~/private-projects",
  "hooks": [{ "name": "show", "command": ["ls", "{path}"] }]
}
```

Without `projects_root` nothing is cloned.

## Mirroring issues

On the board the "Issues" button opens the setting: import only (each open issue once as a card) or sync both ways (linked cards only, Runlane creates no new issues). A Runlane comment can become public on GitHub. GitHub only, not tried with real GitHub yet. Other systems are connected through [sync](/help/abgleich).

## Personal Cockpit

With the "Personal Cockpit" plugin enabled, its board files can be uploaded in [Settings](/settings). You see a preview first.

You can discard open imports in the import area. To switch issue sync off, choose "Off" on the board. Switch off the Cockpit import by disabling the plugin.
