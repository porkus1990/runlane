# Projekte importieren und neu anlegen

## Vorhandene Repositories importieren

Unter [Import](/import) wählst du die Quelle:

- **GitHub-Konto:** Repositories deiner GitHub-Verbindung auswählen.
- **Liste einfügen:** je Zeile `besitzer/name` oder eine GitHub-Adresse.
- **Lokale Ordner:** ein Runner durchsucht seinen `WERKBANK_PROJECTS_ROOT` (zwei Ebenen). Ohne diese Variable gibt es nichts zu finden.

Danach gruppierst du (eine Gruppe wird ein Projekt) und startest die Analyse. Je Repository läuft ein Agent, **nur lesend**, mit einem kleinen Modell. Das kostet Geld bzw. Kontingent (höchstens 1 USD und 15 Minuten je Repository).

In der Vorschau änderst du Namen, Spalten und Karten samt ihrem Typ (Code, Recherche, Aktion). Runlane schlägt Code vor, sobald eine Aufgabe das Repository braucht. Test- und Einrichtungsbefehl werden nur übernommen, wenn du sie ankreuzt, denn der Runner führt sie auf seinem Rechner aus. Importierte Karten landen in „Ideen“ und starten nie von selbst. Ein erneuter Import legt nur Neues an.

Der gesamte Ablauf ist noch nicht mit echtem GitHub und echter Analyse erprobt.

## Neues Projekt aus einer Karte

Eine Karte vom Typ „Neues Projekt“ lässt einen Agent zuerst einen Plan schreiben. Nach deiner [Freigabe](/help/freigaben) legt Runlane das Repository und das Board an; dann baut ein Code-Lauf das Grundgerüst. Das Token braucht dafür „Administration: Read and write“. Ein vorhandenes Repository wird nie übernommen. Mit echtem Anbieter noch nicht erprobt.

Klonen und Nachlauf-Befehle richtest du auf dem Runner in `~/.config/werkbank/hooks.json` ein (nach Änderungen den Runner neu starten):

```json
{
  "projects_root": "~/private-projects",
  "hooks": [{ "name": "anzeigen", "command": ["ls", "{path}"] }]
}
```

Ohne `projects_root` wird nicht geklont.

## Issues spiegeln

Am Board öffnet der Knopf „Issues“ die Einstellung: nur importieren (jedes offene Issue einmal als Karte) oder in beide Richtungen abgleichen (nur verknüpfte Karten, Runlane legt keine neuen Issues an). Nur GitHub, noch nicht mit echtem GitHub erprobt.

## Personal Cockpit

Mit dem aktiven Plugin „Personal Cockpit“ lassen sich dessen Board-Dateien unter [Einstellungen](/settings) hochladen. Du siehst vorher eine Vorschau.

Offene Importe kannst du im Importbereich verwerfen. Zum Deaktivieren des Issue-Abgleichs wähle „Aus“ am Board. Den Cockpit-Import schaltest du durch Deaktivieren des Plugins ab.
