# Zeitplan

Im Kartenfeld „Zeitplan“ gibst du an, wann eine Karte laufen soll.

- **In Worten:** z. B. „jeden Montag um 8“, „werktags um 9:30“, „morgen um 14 Uhr“, „in 2 Stunden“, „am letzten Tag des Monats um 18 Uhr“. Runlane zeigt, wie es den Satz verstanden hat; erst „Übernehmen“ speichert. Unbekannte Wörter werden abgelehnt, nichts wird geraten. Es wird dabei kein Sprachmodell benutzt.
- **Einmalig:** Datum und Uhrzeit. Zum Termin geht die Karte in die Spalte, die Läufe startet. Der Zeitplan ist danach verbraucht.
- **Wiederkehrend:** Cron-Ausdruck (Minute, Stunde, Tag, Monat, Wochentag), Zeitzone und optional ein Ende. Die Karte bleibt als Vorlage; jeder Termin erzeugt eine neue Karte, die läuft.

Eine Karte mit Zeitplan startet **nicht** beim Verschieben in „Umsetzung“, sondern erst zum Termin (oder von Hand). „Alle N Minuten“ geht nur, wenn N die Stunde teilt (z. B. 5, 15, 30), „alle N Stunden“ nur, wenn N den Tag teilt.

## Verpasste Termine

War Runlane zum Termin aus, holt sie den **letzten** verpassten Termin einmal nach (ab 5 Minuten Verspätung gilt ein Termin als verpasst). Unter [Einstellungen](/settings) → „Zeitplan“ abschaltbar; dann gibt es nur einen Kommentar.

Ist die Automatik pausiert (Not-Aus), entstehen die Karten trotzdem, ihre Läufe warten.

Mit „Nicht geplant“ entfernst du den Zeitplan einer Karte. Die Texteingabe verarbeitet deutsche Zeitangaben. Für die englische Oberfläche stehen Datum und Cron-Ausdruck zur Verfügung.
