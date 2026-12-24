# Läufe und Freigaben

## Läufe

Die Karte zeigt ihre Läufe mit Ereignissen, Kosten und Ergebnis. Du kannst abbrechen, erneut starten (neue Sitzung) oder nachbessern (setzt die Sitzung mit deiner Rückmeldung fort). Fragt der Agent zurück, wartet die Karte in „Wartet auf dich“, bis du antwortest.

Grenzen unter [Einstellungen](/settings) → „Automatik und Limits“: Not-Aus, Tagesbudget, gleichzeitige Läufe und Läufe je Karte und Tag (Standard 3). Bei Pause oder verbrauchtem Budget bleiben Läufe in der Warteschlange.

Zusätzlich gilt je Projekt eine eigene Grenze für gleichzeitige Läufe (Standard 1, Board → „Einstellungen“, 1 bis 10). Eine wartende Karte nennt den Grund, zum Beispiel „Wartet auf DEMO-3 (Projektgrenze 1)“.

## Grenzen je Projekt

Am Board unter „Einstellungen“ legen Besitzer und Leitung Tagesbudget, Kosten-, Schritt- und Token-Grenze je Lauf fest. Überschreitet ein laufender Lauf eine Grenze, stoppt der Server ihn. Unter „Obergrenzen“ steht, was Entwickler an einer Karte höchstens einstellen dürfen. Dort lässt sich auch das Vieraugenprinzip einschalten: Wer einen Lauf gestartet hat, bestätigt dessen Freigaben und Merge dann nicht selbst, sofern es eine zweite berechtigte Person gibt.

Ein Lauf, der länger als 14 Tage auf Antwort oder Freigabe wartet, endet (`RUNLANE_PARKED_DAYS`).

## Freigabestufen

Die Stufe steht an der Karte, sonst am Projekt, sonst gilt „external“.

| Stufe | Was passiert |
|---|---|
| `none` | Plugin-Werkzeuge laufen ohne Nachfrage |
| `external` | Werkzeuge, die nach außen wirken (z. B. Mail senden), brauchen deine Freigabe |
| `plan` | zuerst ein Plan ohne Schreibzugriff, nach der Freigabe weiter wie `external` |
| `every_step` | jeder Plugin-Aufruf braucht eine Freigabe, keine Shell und keine Web-Werkzeuge |

## Freigeben

Offene Freigaben stehen unter [Freigaben](/approvals) mit Vorschau (Mail, Termin, Diff, Plan). Du kannst freigeben, den Inhalt ändern oder ablehnen. Ablehnen **ohne** Hinweis beendet den Lauf, mit Hinweis bekommt der Agent ihn zurück. Ein so abgelehnter Plan einer Aktion oder Recherche stellt die Karte nach „Wartet auf dich“, sonst geht sie nach „blockiert“, falls das Board so eine Spalte hat. Nach 24 Stunden läuft eine Freigabe ab; der Lauf bleibt pausiert, bis du ihn fortsetzt.

Der Agent wartet dabei nicht: Er beendet seinen Zug, deine Entscheidung startet einen Folgelauf in derselben Sitzung.

## Immer gesperrt

Unabhängig von der Stufe: Merge, Force-Push oder Push auf den Standard-Branch, Repository löschen oder umstellen und Zahlungen. Erkannt wird das an Werkzeugname und Eingaben; ein irreführend benanntes Werkzeug fällt nur unter die normale Freigabe.

Für Hinweise auf neue Freigaben kannst du [Benachrichtigungen](/help/benachrichtigungen) einschalten. Ein Agentenprofil gibt Hinweise zur Arbeitsweise. Freigabestufen steuern Werkzeugaufrufe und ändern die Betriebssystemrechte eines Plugins nicht.
