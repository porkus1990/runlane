# Abnahmeprotokoll (Vorlage)

[Betriebs-Checkliste](../betriebs-checkliste.md) · [Architektur](architektur.md) · [English](../en/architecture-review.md#acceptance-protocol-template)

Kopiere diese Vorlage für jede Abnahme (eine je Instanz) und fülle sie aus. Trage nur ein, was du selbst geprüft hast. Nicht Geprüftes bleibt leer oder steht als „nicht geprüft“. Keine Geheimnisse, Tokens oder personenbezogenen Daten eintragen.

## 1. Angaben

| Feld | Eintrag |
|---|---|
| Instanz (Bezeichnung, Vertrauensbereich) | |
| Version / Commit / Image-Digest | |
| Datum der Abnahme | |
| Durchgeführt von | |
| Prüfumgebung (Host, Betriebssystem, Docker-Version) | |
| Verwendete Daten (Test oder freigegebene Echtdaten) | |

## 2. Betriebs-Checkliste

Für jeden Abschnitt der [Betriebs-Checkliste](../betriebs-checkliste.md): Ergebnis (bestanden / nicht bestanden / nicht zutreffend / nicht geprüft), Prüfbefehl oder Beobachtung, Nachweis (Dateiname des Protokollauszugs), Bemerkung.

| Abschnitt | Ergebnis | Prüfung und Nachweis | Bemerkung |
|---|---|---|---|
| 1 Zuschnitt und Netz | | | |
| 2 Geheimnisse und Schlüssel | | | |
| 3 Anmeldung und Konten | | | |
| 4 Tokens | | | |
| 5 Runner und Worker | | | |
| 6 Daten, Aufbewahrung, Datenschutz | | | |
| 7 Metriken und Alarme | | | |
| 8 Backups und Wiederherstellung | | | |
| 9 Logs und Container | | | |
| 10 Upgrade und Rückweg | | | |
| 11 Last und Kapazität | | | |

## 3. Messwerte

| Messung | Wert | Bedingung |
|---|---|---|
| Lasttest: Latenz p50 / p95 / p99 | | Hardware, Datensatz, Clients |
| Lasttest: Fehlerrate | | |
| Lasttest: Speicher des Servers | | |
| Restore-Test: Dauer | | Größe der Sicherung |
| Alter der letzten Sicherung beim Test | | |
| Worker-Prüfung `check-worker.sh` | bestanden / nicht bestanden / nicht ausgeführt | |
| Härtungsprüfung `check-hardened.sh` | bestanden / nicht bestanden / nicht ausgeführt | |

## 4. Abweichungen und Restrisiken

Je Zeile eine Abweichung oder ein bekanntes Restrisiko aus [Stand und bekannte Grenzen](../enterprise.md#stand-und-bekannte-grenzen).

| Nr. | Beschreibung | Maßnahme | Verantwortlich | Frist | Akzeptiert (Name, Datum) |
|---|---|---|---|---|---|
| 1 | | | | | |

## 5. Entscheidung

- [ ] Abnahme ohne Auflagen
- [ ] Abnahme mit Auflagen (siehe Abschnitt 4)
- [ ] Nicht abgenommen

Betreiber: ____________________ Datum: __________

Auftraggeber: ____________________ Datum: __________
