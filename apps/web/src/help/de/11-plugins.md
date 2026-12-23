# Plugins schreiben

Ein Plugin ist ein Ordner mit `runlane.plugin.json` und meist einem MCP-Server. Damit bekommen Agents neue Werkzeuge. Die vollständige Anleitung steht in `docs/PLUGINS.md` im Repository.

## Loslegen

```bash
pnpm plugin new mein-plugin
pnpm install
```

Das kopiert `plugins/_template` nach `plugins/mein-plugin`. Unter [Einstellungen](/settings) → „Plugins“ erscheint es als „Nicht installiert“: installieren, Rechte prüfen, aktivieren. Ändert sich das Manifest, musst du erneut bestätigen.

Andere Quellen: ein lokaler Ordner (absoluter Pfad auf dem Server), ein npm-Paket mit genauer Version oder ein Git-Repository mit Commit-ID. Installiert wird ohne Installationsskripte.

## Werkzeuge und Wirkung

Jedes Werkzeug hat im Manifest eine Wirkung: `read` (liest), `internal` (ändert intern) oder `external` (wirkt nach außen, braucht eine [Freigabe](/help/freigaben)). Was nicht genannt ist, gilt als `external`.

Ein Lauf sieht nur die Werkzeuge, die an der Karte unter „Werkzeuge“ stehen (z. B. `mein-plugin.hello`).

## Freigabe je Projekt

Arbeiten in einem Projekt außer dem Besitzer weitere Mitglieder, sind Werkzeuge, die eine Verbindung nutzen (zum Beispiel Gmail), dort gesperrt, bis der Besitzer sie freigibt: am Board unter „Einstellungen“ → „Plugin-Freigabe“, je Werkzeug und Verbindung. Ohne Freigabe startet der Lauf ohne diese Werkzeuge und nennt den Grund im Protokoll.

## Grenzen

- Eigene Kartentypen aus Manifesten sind in der Kartenmaske noch nicht wählbar.
- Berechtigungen im Manifest sind eine Auskunft, sie werden nicht erzwungen.
- Plugin-Oberflächen sind ein einzelnes Skript in einem abgeschotteten Rahmen ohne Netzzugriff.

Zum Abschalten wähle „Deaktivieren“ unter Einstellungen → Plugins. Nicht mehr benötigte Verbindungen entfernst du separat.
