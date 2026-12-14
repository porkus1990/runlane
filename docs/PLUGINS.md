# Plugins schreiben

Ein Plugin gibt Agents zusätzliche Werkzeuge. Es ist ein Ordner mit `werkbank.plugin.json` und meist einem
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
| `werkbank.plugin.json` | Manifest |
| `src/tools.ts` | Werkzeuge |
| `src/mcp.ts` | startet den MCP-Server (`servePlugin`) |
| `ui.js` | Beispiel für eine eigene Seite |
| `package.json` | Abhängigkeiten |

## Werkzeuge

```ts
import { z } from 'zod';
import { defineTool, type PluginServerOptions } from '@werkbank/plugin-sdk';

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
  "werkbank": ">=1.0 <2",
  "mcp": { "command": "node", "args": ["./src/mcp.ts"], "env": { "API_KEY": "${connection.meindienst.secret}" } },
  "connections": [{ "type": "meindienst" }],
  "tools": { "mein-plugin.hello": { "effect": "read" } },
  "permissions": ["network:example.org"]
}
```

| Feld | Bedeutung |
|---|---|
| `id` | Kennung; bei eingebauten Plugins gleich dem Ordnernamen |
| `werkbank` | Versionsbereich der Plugin-Schnittstelle (zurzeit 1.0.0), nicht die Programmversion |
| `mcp` | `{ command, args, env }` (Kindprozess, Arbeitsordner ist der Plugin-Ordner) oder `{ url, headers }` |
| `tools` | je Werkzeug `effect` (Pflicht) und optional `approval_preview`: `email`, `event`, `diff`, `json` |
| `connections` | Verbindungstypen, deren Werte das Plugin braucht; bei Google mit `scopes` |
| `ui` | `{ slot, entry }` mit `slot`: `page`, `project-tab`, `card-panel` |
| `permissions` | wird beim Aktivieren angezeigt, **nicht** technisch erzwungen |
| `card_kinds` | Kartentypen; in der Kartenmaske noch nicht wählbar |

Platzhalter in `env` und `headers`: `${connection.<typ>.secret}`, `${connection.<typ>.<konfigurationsfeld>}` und bei
Google `${connection.google.access_token}` (siehe `plugins/gmail`). Der Typ muss unter `connections` stehen. Variablen
wie `PATH`, `HOME`, `NODE_OPTIONS` oder mit den Präfixen `WERKBANK_`, `GIT_`, `LD_`, `DYLD_` sind verboten. Der
Plugin-Prozess bekommt nur die genannten Variablen und wenige harmlose (wie `HOME`, `PATH`).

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
Cookies. `window.werkbank.ready` liefert den Kontext, `window.werkbank.resize()` passt die Höhe an. Zugriff auf die
API der Runlane gibt es nicht.

## Testen

`connectPlugin` aus `@werkbank/plugin-sdk/testing` (`packages/plugin-sdk/src/testing.ts`) startet den MCP-Server im
selben Prozess:

```ts
const client = await connectPlugin(plugin);
const result = await client.callTool({ name: 'mein-plugin.hello', arguments: { name: 'Welt' } });
```

Für Images: Ein neues eingebautes Plugin mit eigenen Abhängigkeiten muss beim Docker-Build mit installiert werden
(siehe `Dockerfile`).

## Noch nicht vorhanden

Server-Hooks für eingebaute Plugins, Auslöser (Webhooks, Zeitpläne eines Plugins) und der Kartentyp, mit dem ein
Agent selbst ein Plugin baut.
