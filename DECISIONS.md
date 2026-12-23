# Entscheidungen

Format: `E-xx · Datum · Entscheidung · Begründung`. Neue Einträge unten anhängen. Die Nummern E-01 bis E-55 gehören zu einer früheren Entwicklungslinie. Sie erscheinen hier, sobald die zugehörige Funktion übernommen ist.

- **E-02** · 2026-12-17 · Migrationen werden in der Merge-Reihenfolge erzeugt, nie zwei gleichzeitig. · Gleiche Nummern mit verschiedenem Inhalt lassen sich nicht zusammenführen.
- **E-03** · 2026-12-17 · Neue Sicherheitsvorgaben sind standardmäßig streng (fail-closed). Aufbewahrungsfristen bleiben Opt-in, weil automatisches Löschen Daten vernichtet. · Vergessene Einträge sollen sperren, nicht öffnen.
- **E-05** · 2026-12-17 · Schwachstellen werden vor der Veröffentlichung einer Korrektur nicht in Issues, Commits oder PR-Texten beschrieben. · Das Repository ist öffentlich.
- **E-07** · 2026-12-17 · SQLite bleibt das Einzelknotenprofil. · Mehrknotenbetrieb erst, wenn ihn jemand braucht.
- **E-56** · 2026-12-23 · Diese Linie ist die einzige Baulinie. Funktionen der früheren Linie werden einzeln übernommen, nicht gemergt. · Beide Seiten haben dieselben Dateien und Migrationsnummern unterschiedlich weiterentwickelt.
- **E-57** · 2026-12-23 · Werkzeuge, die der Runner aus Projektdateien errät, sind nur ein Hinweis im Lauf. Verbindlich ist `defaults.required_tools` je Projekt, geprüft nach dem Einrichtungsbefehl. · Eine Textänderung braucht kein SDK, und der Einrichtungsbefehl kann Fehlendes installieren.
- **E-58** · 2026-12-23 · Commits brauchen eine GitHub-noreply-Adresse; Hook und CI prüfen das. Am selben Tag wurde die Historie von `main` dafür einmalig neu geschrieben. · Private Adressen gehören nicht in ein öffentliches Repository.
