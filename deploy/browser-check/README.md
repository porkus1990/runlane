# Lokaler Browser-Prüfauftrag

Ein separater Aufruf des Runner-Pakets prüft eine lokale Vorschau mit einem
synthetischen Testkonto. Der Auftrag akzeptiert eine Projekt-ID (ULID), einen
Profilnamen, den vollständigen Git-Commit und einen Namen für den Versuch. Die
Vorschauadresse, Anmeldedaten und erwarteten Oberflächenzustände kommen aus
Dateien, die der Betreiber bereitstellt.

```sh
pnpm --filter @werkbank/runner run browser-check \
  /absoluter/pfad/zu/profilen \
  "$PWD/test-results/plan/E03" \
  01ARZ3NDEKTSV4RRFFQ69G5FAV lokal 914ed756f00857e93a396a2a985664ec889d50f2 versuch-01
```

Der Aufruf benötigt Linux, `/usr/bin/chromium` mit aktiver Chromium-Sandbox
und die Playwright-Abhängigkeit des Runlane-Checkouts. Der
Betreiber legt Profil- und Ausgabepfade fest. Das Profilverzeichnis liegt
außerhalb des Projekt-Checkouts, gehört dem Worker-Benutzer und hat Modus
`0700`. Die JSON-Dateien darin gehören demselben Benutzer und haben Modus
`0600`. Das Verzeichnis und dessen Eltern müssen unter Betreiberkontrolle
liegen. Der Worker erhält einen eigenen Betriebssystem-Account und eine
temporäre Arbeitsumgebung. Die Vorschau enthält ausschließlich Testcode und
synthetische Daten.

Mit bereits installierten Abhängigkeiten lässt sich derselbe Einstieg über
`node deploy/browser-check/worker.mjs` mit den oben gezeigten Argumenten
aufrufen.

## Profildateien

Für den Aufruf oben heißt das Profil `01ARZ3NDEKTSV4RRFFQ69G5FAV.lokal.json`.

```json
{
  "enabled": true,
  "commit": "914ed756f00857e93a396a2a985664ec889d50f2",
  "origin": "http://127.0.0.1:4318",
  "path": "/",
  "browser": "chromium",
  "device": "mobile",
  "timeoutMs": 12000,
  "locale": "de-DE",
  "dataVersion": "fixture-v1",
  "testFile": "preview.test.json",
  "credentialsFile": "preview.credentials.json",
  "requests": [
    { "method": "POST", "path": "/login" },
    { "method": "GET", "path": "/session" },
    { "method": "GET", "path": "/image.svg" }
  ]
}
```

Der Betreiber prüft die Commit-Zuordnung der lokalen Vorschau beim Bereitstellen
des Profils. Der Worker verlangt denselben Commit im Auftrag. Er akzeptiert
`mobile` (390 × 844) und `desktop` (1440 × 940), jeweils bei DPR 1,5,
sowie `de-DE` und `en-US`. Die Frist beträgt 500 bis 60.000 Millisekunden.
Die Route aus `path` ist für GET erlaubt. Jede zusätzliche Anfrage braucht
einen exakten Pfad und die passende Methode in `requests`. Die Freigabe endet
bei Weiterleitungen, fremden Ursprüngen, nicht gelisteten Pfaden, Querystrings,
anderen Frames oder WebSockets. Service Worker sind deaktiviert.

Die deklarative Testdatei enthält `usernameLabel`, `passwordLabel`,
`loginButton`, `authenticatedHeading`, `actionButton`, `longText` und
`expectedAlert`. Alle Felder sind genaue erwartete Texte oder zugängliche
Namen. `longText` enthält mindestens 80 Zeichen im erwarteten Absatz.
Nach der Anmeldung prüft der Worker lange Texte auf Überlauf, Bilder auf
Ladefehler und Alternativtext, die Medienabfrage für reduzierte Bewegung,
die Fokusreihenfolge und die fokussierte Schaltfläche. Enter löst die
vorgesehene Testaktion aus. Der erwartete Fehler erscheint als Alert. Die
Zugangsdaten liegen als JSON mit `username` und `password` in der privaten
Datei. Das Profil ist nur für widerrufbare Testzugänge vorgesehen.

## Ergebnis und Rückweg

Jeder Versuch erhält einen eigenen Browserprozess und einen frischen Kontext.
Der Worker schließt beides bei Abschluss, Fristablauf oder Abbruch per
SIGINT/SIGTERM. Der Ergebnisordner enthält `result.json` mit Commit, Profil,
Browserstand, Datum, Sprache und Datenversion. Nach erfolgreichem Seitenaufruf
enthält er außerdem `preview.png` aus der Vorschau vor der Anmeldung und
das Ergebnisfeld `screenshotSha256` mit dem SHA-256-Wert der PNG-Datei. Erst danach
liest der Worker die Zugangsdaten. Die Zuordnung bezieht sich auf den im
Operatorprofil gebundenen Commit. Traces, Videoaufnahmen, Netzwerkmitschnitte,
Cookie-Dateien und Browserlogs sind deaktiviert. Ein vorhandener Versuch
wird abgelehnt, bevor ein Browser startet.

Für einen Rückweg setzt der Betreiber `enabled` auf `false` oder entfernt
die Profildatei, beendet laufende lokale Worker und widerruft den Testzugang.
Erzwungene Prozessabbrüche erfordern die Bereinigung der temporären
Arbeitsumgebung durch den Betreiber.

Der Produktbetrieb erfordert die isolierte Netz- und Geheimnisvermittlung
aus B03 sowie eine revisionsgebundene Vorschau. Externe Adressen bleiben
bis dahin gesperrt. Der lokale Worker ist weder an den produktiven
Runlane-Dispatcher noch an Provisionierung oder Veröffentlichung gekoppelt.

```sh
node --test deploy/browser-check/worker.test.mjs
```
