# Sync: user interface (sources, links, mapping)

Status: packages SY-10a and SY-10b. API: [docs/api/sync.md](../../api/sync.md). German: [oberflaeche.md](../../sync/oberflaeche.md).

## Settings, section "Sync sources" (owner only)

The section is only rendered when `/api/auth/me` reports the owner; the server enforces it as well.

- **Source list**: name, connector, state (Active, Paused, Error), last and next run, error code of the last run, number of discovered and linked boards.
- **Add source**: name, connector, configuration, access connection (from the instance's connections), schedule (cron with 5 fields, empty = on request only) and the behaviour for new boards (Propose, Create a project automatically, Ignore). The configuration form is generated from the connector's JSON Schema (`GET /api/sync/connectors`): text, number (integer, bounds), yes/no, choice, list of texts (one per line) and nested objects; required fields and descriptions come from the schema, anything unknown becomes a JSON field. The server validates the configuration again.
- **Edit, pause, delete**: deleting asks first and removes the source with boards, links, runs and conflicts; created cards stay.
- **Discover now**: starts board discovery; the board list refreshes itself for a few seconds.

### Connecting discovered boards

"Show boards" lists the discovered boards with their state (Proposed, Linked, Ignored). Several boards can be selected. For each selected board:

| Setting | Default |
|---|---|
| Target: **As a new project** (name prefilled with the board name) or **Assign to an existing project** | new project |
| Profile (only if the connector offers stored profiles) | no profile |
| Direction: Import only or Both directions | Import only |
| Conflict rule | Resolve manually |

"Connect selected" sends all boards in one request (all or nothing) and shows the result per board. "Ignore" hides proposed boards. Afterwards look at the dry run in the project before the first sync runs.

## Project, button "Sync"

Project leads and the owner always see the button; other members only if the project has links, and then read only (rights come from the server, fail closed). Each link (also from several sources) shows: source, board, direction, conflict rule, state, last and next run, error code, open conflicts.

- **Edit mapping**: status field, status value to column (role or a concrete column of the project), external field to card field (title, text, priority, labels, type or a free field), lists of writable and protected fields (protected wins). Local checks (empty or duplicate names, limits) before saving.
- **Columns with a trigger**: the switch "Allow columns with a trigger" is only editable by the owner, warns and asks for confirmation before releasing; the release is in the audit log. If a status value targets such a column the UI points it out.
- **Dry run**: shows a table of the planned changes (kind, title, fields) without writing. "Sync now" stays disabled until a dry run was viewed (for links without a previous run and after a changed mapping).
- **Pause/resume**, **Delete link** (with confirmation; the cards stay).

New links are created in the settings under "Sync sources".

## Status, conflicts and origin (SY-10b)

**Status per link.** In the "Sync" dialog every link shows a badge "State: Active/Paused/Error" (text, not only colour), "N open conflicts", the last and next run, the last error as translated text (fixed error classes, never the raw server text) and the last five runs: kind (pull, write back, discover boards), state, start, duration and counters (created, changed, archived, conflicts, written back). The view updates through the server event `sync.link` (see [sync API](../../api/sync.md#live-ereignis)), not on a timer. The "Sync" button of the project carries the badge "N open conflicts".

**Conflict list (leads and owner).** Below the links the open conflicts are listed, grouped by card. Each conflict shows the field and a comparison "Ours" and "External". The server keeps only hashes (E-40); both values are read afresh when the list opens (`GET .../sync-conflicts/:conflict/values`, shortened to 2000 characters) and shown as plain text, never as HTML. If the external system cannot be read right now or the item is gone, a note replaces the value; resolving stays possible. "Keep our version" and "Take the external version" ask first; afterwards a message confirms the result and the list refreshes. Other members see neither list nor values (rights from the server, fail closed).

**Origin on cards.** Cards created by the sync (`external_ref.provider = sync`) show "from <source> · <board>" in the card panel (names from the project's links, the connector name as a fallback) and, if the original has an address, the link "Open original". Only `http` and `https` are linked (`target="_blank"`, `rel="noopener noreferrer"`); any other address is not linked. The board tile shows "from <source>" and, for leads and the owner, the badge "Conflict" when a conflict is open.

## Test connector for browser tests

With `RUNLANE_E2E_FAKE_SYNC=1` the server registers the in-memory connector `fake` with three invented boards and the profile `standard` (`apps/server/src/modules/sync-e2e-fake.ts`). Only `playwright.config.ts` sets the variable; in operation it stays unset and the module does nothing. Also only then there is the test helper `POST /api/test/sync-fake/change` (owner; changes an item of the fake system from outside to provoke a conflict); without the variable the route is not registered and is not part of the OpenAPI contract. Specs: `e2e/sync-sources.spec.ts`, `e2e/sync-conflicts.spec.ts`.
