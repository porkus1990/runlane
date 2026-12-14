# Update-Hinweise

Die Prüfung startet bei bewusst konfigurierter Quelle. Beim Standardwert off bleibt der Netzwerkabruf abgeschaltet. Setze WERKBANK_UPDATE_CHANNEL auf alpha oder stable sowie WERKBANK_UPDATE_SOURCE auf die HTTPS-Adresse des Betreiber-Feeds. Beide Werte gehören zur Umgebung des Servers. Bei Compose müssen sie an den Container weitergegeben werden.

Der Server ruft den Feed nach Start und anschließend täglich ab. Er sendet weder Kontodaten noch die installierte Version. Keine Weiterleitungen, Zeitlimit fünf Sekunden, maximal 64 KiB. Der Kanal stable berücksichtigt ausschließlich stabile Versionen. Bei einem Ausfall bleiben die letzten erfolgreichen Werte im Prozessspeicher erhalten.

Nur Besitzer können GET /api/updates lesen oder POST /api/updates/check aufrufen. Der Endpoint meldet installierte und zuletzt bekannte Version, Kanal, Status und Prüfzeiten. Der Vorgang lädt keine Installationsdateien herunter. Vor einem manuell durchgeführten Versionswechsel die Sicherungsanleitung in docs/betrieb.md beachten.

```json
{"schema":1,"releases":[{"version":"0.1.0-alpha.2","notes":"https://example.org/release"}]}
```
