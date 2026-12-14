# Aktualisieren und zurückkehren

Eine Aktualisierung wird zuerst in einem isolierten Datenverzeichnis mit einer bestätigten Sicherung geprüft.
Der bisherige Image-Bezeichner und die Sicherungs-ID bleiben für die Rückkehr erhalten. Niemals zwei Server
gleichzeitig auf dasselbe Datenverzeichnis zeigen lassen.

## Alpha-Trockenlauf

`deploy/alpha/upgrade.sh` verlangt zwei ausdrücklich benannte Images, absolute Pfade und eine Datei
`.alpha-test-data` im Wegwerf-Datenverzeichnis. Ohne `--apply` wird nur der Ablaufplan ausgegeben:

```sh
deploy/alpha/upgrade.sh --from werkbank:test-base --to werkbank:test-candidate \
  --data /tmp/werkbank-alpha-data --backup /tmp/werkbank-alpha-backups
```

Der Schreibpfad erfordert zusätzlich `WERKBANK_ALPHA_ALLOW_APPLY=1`; er erzeugt zunächst eine Sicherung über
die vorhandene CLI. Ein fehlerhafter Kandidat darf erst nach erfolgreicher Prüfung der Sicherung gestoppt und
durch das vorherige Image mit einer Kopie der Sicherung ersetzt werden.

## Wiederherstellung

Der Server muss gestoppt sein. `deploy/alpha/restore.sh` prüft Manifest, Datenbank, absolute und getrennte
Pfade und ruft anschließend die bestehende Restore-CLI auf. Die CLI verschiebt vorhandene Daten nach
`before-restore-*`, statt sie zu löschen. Repos und Worktrees sind nicht Teil einer Sicherung und müssen
separat behandelt werden.

Diese Anleitung und Skripte wurden nur mit synthetischen Testdaten geprüft. Es wurde kein laufender Dienst,
keine produktive Sicherung und kein externes Image verändert.
