# Plugins schreiben

Ein Plugin gibt Agents zusätzliche Werkzeuge. Es ist ein Ordner mit `runlane.plugin.json` und meist einem
MCP-Server; jeder vorhandene MCP-Server wird mit einem Manifest zum Plugin. Verbindlich sind das Schema
(`packages/shared/src/plugin-manifest.ts`) und die Prüfungen (`packages/plugin-sdk/src/manifest.ts`).

## Anlegen

```bash
pnpm plugin new mein-plugin     # Kleinbuchstaben, Ziffern, Bindestrich
pnpm install
```

Kopiert `plugins/_template` nach `plugins/mein-plugin`:

| Datei | Inhalt |
|---|---|
| `runlane.plugin.json` | Manifest |
| `src/tools.ts` | Werkzeuge |
| `src/mcp.ts` | startet den MCP-Server (`servePlugin`) |
| `ui.js` | Beispiel für eine eigene Seite |
| `package.json` | Abhängigkeiten |

## Werkzeuge

```ts
import { z } from 'zod';
import { defineTool, type PluginServerOptions } from '@runlane/plugin-sdk';

export const plugin: PluginServerOptions = {
  name: 'mein-plugin',
  version: '0.1.0',
  tools: [
    defineTool({
      name: 'mein-plugin.hello',
      effect: 'read',
      description: 'Grüßt jemanden.',
      input: z.object({ name: z.string() }),
      run: ({ name }) => `Hallo ${name}!`,
    }),
  ],
};
```

Gibt `run` eine Zeichenkette zurück, ist sie das Ergebnis; alles andere wird als JSON geliefert. Node führt die
`.ts`-Dateien direkt aus (kein Build): relative Importe mit `.ts`-Endung, keine `enum`s, keine Parameter-Properties.
Plugins aus npm müssen dagegen JavaScript liefern.

## Manifest

```json
{
  "id": "mein-plugin",
  "name": "Mein Plugin",
  "version": "0.1.0",
  "runlane": ">=1.0 <2",
  "mcp": { "command": "node", "args": ["./src/mcp.ts"], "env": { "API_KEY": "${connection.meindienst.secret}" } },
  "connections": [{ "type": "meindienst" }],
  "tools": { "mein-plugin.hello": { "effect": "read" } },
  "permissions": ["network:example.org"]
}
```

| Feld | Bedeutung |
|---|---|
| `id` | Kennung; bei eingebauten Plugins gleich dem Ordnernamen |
| `runlane` | Versionsbereich der Plugin-Schnittstelle (zurzeit 1.0.0), nicht die Programmversion. Der alte Name `werkbank` (Feld) und `werkbank.plugin.json` (Datei) wird weiter gelesen, `runlane` hat Vorrang; der Plugin-Host warnt beim Laden. Im Plugin-UI bleibt `window.werkbank` als Alias von `window.runlane` |
| `mcp` | `{ command, args, env }` (Kindprozess, Arbeitsordner ist der Plugin-Ordner) oder `{ url, headers }` |
| `tools` | je Werkzeug `effect` (Pflicht) und optional `approval_preview`: `email`, `event`, `diff`, `json` |
| `connections` | Verbindungstypen, deren Werte das Plugin braucht; bei Google mit `scopes` |
| `ui` | `{ slot, entry }` mit `slot`: `page`, `project-tab`, `card-panel` |
| `permissions` | vom Plugin angefragt und beim Aktivieren angezeigt, **nicht** technisch erzwungen (kein Schutz, keine Sperre; die Oberfläche nennt sie „angefragt“) |
| `card_kinds` | Kartentypen; in der Kartenmaske noch nicht wählbar |

Platzhalter in `env` und `headers`: `${connection.<typ>.secret}`, `${connection.<typ>.<konfigurationsfeld>}` und bei
Google `${connection.google.access_token}` (siehe `plugins/gmail`). Der Typ muss unter `connections` stehen. Variablen
wie `PATH`, `HOME`, `NODE_OPTIONS` oder mit den Präfixen `RUNLANE_`, `GIT_`, `LD_`, `DYLD_` sind verboten. Der
Plugin-Prozess bekommt nur die genannten Variablen und wenige harmlose (`PATH`, `LANG`, `LC_*`, `TZ`, `NODE_ENV`,
`NODE_NO_WARNINGS`); keine Variablen des Servers (`RUNLANE_*`, `WERKBANK_*`, Schlüssel, Tokens, Proxy-Zugangsdaten).
`HOME` und `TMPDIR` zeigen auf ein eigenes Arbeitsverzeichnis `<Daten>/plugins/<id>/work` (Rechte 0700), das beim
Entfernen des Plugins gelöscht wird.

### Integrität und Quellen

- **Prüfsumme des Codes:** Bei Installation und Aktivierung wird eine SHA-256-Prüfsumme des Plugin-Ordners gespeichert
  (sortierte Pfade, Inhalte, Ausführungsbit; ohne Zeitstempel, Symlinks werden nicht verfolgt, `.git` zählt nicht; bei
  npm-Paketen inklusive Abhängigkeiten). Bei **jedem** Start wird sie geprüft. Weicht sie ab, startet das Plugin nicht;
  unter Einstellungen > Plugins steht „Änderung bestätigen“, nach der Bestätigung durch den Besitzer läuft es wieder.
  Audit-Ereignis `plugin.changed`. Plugins, die vor dieser Prüfung aktiviert wurden, müssen einmal bestätigt werden.
  Eingebaute Plugins sind ausgenommen (sie gehören zum Server).
- **Erlaubte Quellen:** Der Besitzer kann unter Einstellungen > Plugins (`PUT /api/plugins/sources`) festlegen, welche npm-Pakete
  (`name`, `@bereich/*`, `*`), Git-Hosts (`github.com`, `*.example.org`) und ob lokale Ordner erlaubt sind. Ohne Liste
  ist jede Quelle erlaubt (die Diagnose weist darauf hin, solange externe Plugins installiert sind); mit Liste
  werden andere Quellen mit 400 `plugins.source_not_allowed` abgelehnt. Ein lokaler Ordner wird kanonisiert gespeichert
  (absolut, ohne `..`, Symlinks aufgelöst, nicht im Datenverzeichnis).
- **Grenze:** Plugins laufen weiter als Kindprozess des Servers mit denselben Betriebssystemrechten, ohne Container,
  Datei- oder Netzsperre. Eine Ausführung im Container ist als spätere Stufe geplant.

Verbindungen eigener Typen lassen sich bisher nur über die API anlegen (`POST /api/connections`); die Oberfläche kennt
GitHub, Gitea, GitLab, Anthropic und Google.

## Wirkung und Freigaben

| `effect` | Bedeutung | Freigabe nötig |
|---|---|---|
| `read` | liest nur | nur bei Stufe `every_step` |
| `internal` | ändert etwas, das nicht nach außen wirkt | nur bei Stufe `every_step` |
| `external` | wirkt nach außen | außer bei Stufe `none` |

Ein Werkzeug, das nicht im Manifest steht, gilt als `external` und braucht **immer** eine Freigabe. Merge,
Force-Push, Löschen oder Umstellen von Repositories und Zahlungen sind zusätzlich gesperrt.

## Was ein Lauf sieht

Nur die Werkzeuge, die an der Karte unter „Werkzeuge“ stehen, als `<plugin>.<werkzeug>`. Der Agent sieht sie mit `_`
statt Punkt (`mein-plugin_hello`). Die Plugin-Server laufen als Kindprozesse des Runlane-Servers, auch bei Läufen
auf einem entfernten Runner; ihre Geheimnisse erreichen den Agent nicht (`docs/sicherheit.md`). Ein Lauf, dessen
Plugins ein Geheimnis bekommen, hat keine Shell. Aufrufe werden in `<Daten>/logs/plugin-calls/<Lauf>.jsonl`
protokolliert.

## Installieren

Unter Einstellungen → „Plugins“. Quellen:

- **eingebaut:** Ordner unter `plugins/` (mit `_` beginnende werden nicht angezeigt),
- **lokaler Ordner:** absoluter Pfad auf dem Server,
- **npm:** genaue Version, `paket@1.2.3`,
- **Git:** `https://…#<40-stellige Commit-ID>` (auch `ssh://`, `file://`).

Installiert wird immer mit `--ignore-scripts`. Erst nach der Bestätigung ist das Plugin aktiv; ändert sich das
Manifest, ist eine neue Bestätigung nötig. Änderungen am **Code** eines lokalen Ordners erkennt das nicht. Plugins
sind Programme mit den Rechten des Servers: nur vertrauenswürdige installieren.

## Oberfläche

`entry` ist ein einzelnes Skript ohne Imports. Es läuft in einem abgeschotteten Rahmen ohne Netzzugriff und ohne
Cookies. `window.runlane.ready` liefert den Kontext, `window.runlane.resize()` passt die Höhe an. Zugriff auf die
API der Runlane gibt es nicht.

## Testen

`connectPlugin` aus `@runlane/plugin-sdk/testing` (`packages/plugin-sdk/src/testing.ts`) startet den MCP-Server im
selben Prozess:

```ts
const client = await connectPlugin(plugin);
const result = await client.callTool({ name: 'mein-plugin.hello', arguments: { name: 'Welt' } });
```

Für Images: Ein neues eingebautes Plugin mit eigenen Abhängigkeiten muss beim Docker-Build mit installiert werden
(siehe `Dockerfile`).

## Sync-Konnektoren

Ein Plugin kann einen oder mehrere **Sync-Konnektoren** mitbringen, mit denen Runlane Boards eines anderen Systems
abgleicht (Vertrag: [Sync-Vertrag](sync/vertrag.md)). Konnektoren von Dritten laufen
immer als Plugin, nie im Serverprozess.

**Manifest.** Die Fähigkeit steht im Abschnitt `sync`, dazu die Berechtigung `sync` unter `permissions`
(ohne sie ist das Manifest ungültig); jeder Konnektor nennt Name, Version und Fähigkeiten (`pull` ist Pflicht):

```json
{
  "mcp": { "command": "node", "args": ["./src/mcp.ts"] },
  "permissions": ["sync", "network:boards.example.invalid"],
  "sync": { "connectors": [
    { "name": "example-board", "version": "0.1.0", "capabilities": ["pull", "push", "comments"] }
  ] }
}
```

Der Server muss ein `command` starten können (kein `url`-Server). Eine Änderung am Abschnitt `sync` ändert die
Prüfsumme des Manifests: das Plugin startet erst wieder, wenn der Besitzer die Änderung bestätigt (wie bei jeder
Manifeständerung). Ein Plugin ohne `sync` bekommt nie einen Konnektor-Aufruf.

**Konnektor schreiben.** `defineConnector` (aus `@runlane/plugin-sdk`, das auch den Vertrag aus
`@runlane/sync-sdk` wieder ausgibt) liefert die Fabrik; `servePlugin({ …, connectors: { '<name>': fabrik } })`
macht sie erreichbar. Die Vorlage `plugins/_template/src/example-connector.ts` zeigt alles an einem erfundenen
System. Der Konnektor sieht nur seinen `ConnectorContext`: `fetch`, `credentials`, `logger`, `now`, `signal`.

**Wie ein Aufruf läuft.** Der Server startet den Plugin-Prozess pro Aufruf (bereinigte Umgebung, eigenes Arbeits-
verzeichnis, siehe oben) und schickt `describe`, `listBoards`, `pull`, `push`, `addComment` oder `verifyWebhook` über
drei interne MCP-Werkzeuge (`runlane_sync_start`, `_resume`, `_abort`; sie stehen nicht im Manifest und sind für
Agenten unsichtbar). Das Plugin braucht keinen eigenen Netzzugang: jede HTTP-Anfrage des Konnektors geht als
Ereignis an den Server, der sie mit seinem gepinnten Abrufer ausführt und die Antwort zurückgibt (Antworttext als
UTF-8-Text, höchstens 4 MiB, Anfragetext höchstens 1 MiB, höchstens 200 Anfragen je Aufruf, Weiterleitungen
werden nicht gefolgt, sondern an den Konnektor gereicht). Erlaubt sind nur Hosts, die das Manifest als
`network:<host>` (auch `network:*.beispiel.org` oder `network:*`) nennt und der Besitzer bestätigt hat; andere
Anfragen scheitern im Konnektor mit einem Netzfehler. Die Zugangsdaten der gewählten Verbindung gehen als
undurchsichtiger Wert nur in diesen einen Aufruf und werden nicht gespeichert.

**Prüfung der Antworten.** Alles, was das Plugin liefert, ist fremd: Größe (Ergebnis höchstens 8 MiB), Zeitlimit
(Standard 60 s je Aufruf, Abbruch ruft den Prozess ab) und die Zod-Schemas aus dem Vertrag werden vom Server
geprüft. Verstöße enden als `PluginBridgeError` (eine `SyncError` mit festem `code`): `plugin_response_invalid`,
`plugin_response_too_large`, `plugin_timeout`, `plugin_unavailable`, `plugin_protocol_error`, `plugin_fetch_limit`.
Fehler des Konnektors behalten ihre Klasse; Texte werden von Zugangsdaten bereinigt, unerwartete Fehler werden zu
einem festen Text.

**Registry.** `apps/server/src/sync/registry.ts` führt eingebaute und Plugin-Konnektoren zusammen auf
(`syncRegistry(app.ctx).list()`; Schlüssel `<name>` bzw. `<plugin>.<name>`). Es werden nur aktivierte Plugins mit
unverändertem Manifest aufgeführt. Eingebaute Konnektoren melden sich mit `registerBuiltin`.

**Testen.** `pnpm plugin test-connector plugins/<id>` führt `src/connector.test.ts` des Plugins aus, das
`runConnectorContract` gegen eine Testattrappe des Systems aufruft (Vorlage: `example-system.ts`) und mit
`connectorManifestProblems` prüft, dass der Konnektor genau das meldet, was im Manifest steht. Der Ordner muss
unter `plugins/` liegen.

Grenzen: Der Plugin-Prozess läuft ohne Container mit den Rechten des Servers und hat deshalb technisch weiter
Netzzugang; die Beschränkung auf bestätigte Hosts gilt für den vorgesehenen Weg über `ctx.fetch`, nicht als
Sandbox. Die Zugangsdaten sieht das Plugin im Klartext, solange der Aufruf läuft.

## Noch nicht vorhanden

Server-Hooks für eingebaute Plugins, Auslöser (Webhooks, Zeitpläne eines Plugins) und der Kartentyp, mit dem ein
Agent selbst ein Plugin baut.
