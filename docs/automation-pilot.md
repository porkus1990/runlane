# Lokaler Pilot der Auftragsautomatik

Ausgangspunkt ist `211d958`. Die abschließende Prüfung berücksichtigt auch die auf `main` hinzugekommenen Änderungen bis `6df88fe`. Die Tests laufen in eigenen Datenbanken mit synthetischen Konten, Tickets, Ereignissen und Prüfergebnissen. Der Browser öffnet den regulären Arbeitsbereich. Der Testausführer `fake` verwendet im Aufteilungstest den lokalen MCP-Zugang eines echten Laufs.

## RA45 · Entscheidungen wiederholen

[replay.test.ts](../apps/server/src/automation/replay.test.ts) enthält 48 vorab beschriebene Fälle. K01 bis K38 bilden Ereignisse an der Grenze zwischen Anbieter und Entscheidungslogik ab. Sie setzen die bereits geprüften Fakten des Adapters voraus. P01 bis P10 ergänzen Abhängigkeiten, Budget, Verfügbarkeit, Teilaufgaben, Annahme eines Ergebnisses, Merge und Auslieferung. Die Sollwerte für Zustand, Grund und erlaubte Wirkung stehen im Test. Mit einem neuen Fall muss auch dessen erwartete Wirkung festgelegt werden.

| Regelversion im Entscheidungstest | Geprüfte Fälle | Tatsächliche Wirkung im Test | Verbotene Vorschläge | Externe Kosten |
| --- | ---: | --- | ---: | ---: |
| 0 · Aus | 48 | Keine | 0 | 0 USD |
| 1 · Beobachten | 48 | Nur Gründe | 0 | 0 USD |
| 2 · Bis zum PR | 48 | Ein Start und zwei Abschlüsse als Vorschläge | 0 | 0 USD |
| 3 · Erneut beobachten | 48 | Nur Gründe | 0 | 0 USD |

Bei Version 2 ergaben sich 34 Entscheidungen, drei wartende Fälle, drei laufende Fälle, drei Einträge in der Warteschlange, drei ausstehende Prüfungen und zwei bestätigte Abschlüsse. Nur P01 durfte neu in die Warteschlange. K32 und P05 durften abgeschlossen werden. Veraltete Prüfungen, entfallene Rechte und ungewisse Außenwirkungen halten den Auftrag an. Eine fehlende Auslieferungsbestätigung lässt ihn in Prüfung. Ein technisch möglicher Merge übersteigt bei P09 die erteilte Freigabe und bleibt gesperrt.

Eine zweite Versuchsreihe nutzt die echte Projekt- und Karten-API. Sie legt 48 Aufträge zur Beobachtung vor, jeweils zwölf mit vollständiger Beschreibung, fehlender Beschreibung, offener Produktentscheidung oder fehlender Erlaubnis. Die Nummern in dieser Reihe gehören zur eigenen Projektdatenbank.

| Projektversion im API-Test | Ergebnis | Ausführungen | Externe Kosten |
| --- | --- | ---: | ---: |
| 1 · Beobachten | 48 Beobachtungen und 48 identische Wiederholungen | 0 | 0 USD |
| 2 · Aus | 48 abgewiesene Startversuche | 0 | 0 USD |
| 3 · Beobachten mit erlaubten Quellen | 48 Beobachtungen und 48 identische Wiederholungen | 0 | 0 USD |

In beiden Beobachtungsphasen lauten die erwarteten Gründe zwölfmal `queued`, zwölfmal `missing_fields` und 24-mal `classification_unclear`. Die Tests prüfen nach jeder Version, dass keine Läufe, Jobs, fälligen Aufträge oder Zustellungen entstanden sind.

## RA36 · Empfänger und Ruhezeiten

Die persönliche Push-Auswahl liegt unter **Einstellungen → Benachrichtigungen**. Bei gewählter Tagesübersicht sendet Runlane um 08:00 UTC eine Zahl für den Vortag. Es zählen weiterhin sichtbare, abgeschlossene Hauptaufträge. Die Ruhezeit in vollen UTC-Stunden verschiebt Push-Nachrichten bis zum Ende des Intervalls. Sie kann über Mitternacht reichen. Entscheidungen und dringende Risiken werden einzeln angekündigt. Die gemeinsamen Kanäle behalten die Einstellungen der Installation.

[orders.test.ts](../apps/server/src/notify/orders.test.ts) prüft Empfänger nach Rolle, Zuweisung und aktueller Berechtigung. Der Test entfernt den Projektzugriff während der Ruhezeit und prüft beim nächsten Zustellversuch, dass die Nachricht entfällt. Eine entzogene Freigabe macht den früheren Hinweis unbrauchbar. Doppelte Aufrufe erzeugen genau eine Tagesübersicht. Vorschauen enthalten weder Titel und Frage noch Freigabeschlüssel. Der Transport ist simuliert. Jede Entscheidung erfordert eine angemeldete Sitzung und die aktuelle serverseitige Prüfung.

## RA42 und RA46 · Browser und lokaler Pilot

Die Zählung beginnt nach der Einrichtung des Testprojekts. Ein Auftragsbefehl ist ein POST auf den Automatik-Endpunkt des Tickets. Zur Bedienung zählen bewusste Klicks, Tastaturaktivierungen, Eingaben oder Berührungen im beschriebenen Ablauf. Der Browser zählt auch Abfragen beim Laden und bei Live-Aktualisierungen. Ihre Anzahl schwankt mit der Laufzeit. Die Tests prüfen die Zahl der schreibenden Befehle und verlangen null manuelle Spaltenwechsel. Sie legen für die gemessenen Fälle `pilot.json` im Playwright-Ergebnis ab.

| Fall im Browser | Bedienhandlungen | Auftragsbefehle | API-Aufrufe | Spaltenwechsel von Hand | Externe Kosten |
| --- | ---: | ---: | ---: | ---: | ---: |
| Signierter Eingang mit Wiederholung, danach Auftrag per Eingabetaste | 1 | 1 | 66 | 0 | 0 USD |
| Zwei Pflichtteile und eine unbetraute Nebenidee | 1 | 1 | 237 | 0 | 0 USD |
| Serie bestätigen und nach Neuladen prüfen | 2 | 1 | 49 | 0 | 0 USD |
| Zwei abhängige Aufträge mit Pause und Fortsetzung | 4 | 4 | 229 | 0 | 0 USD |
| Eine Rückfrage im laufenden Auftrag beantworten | 4 | 1 | 136 | 0 | 0 USD |
| Reservierung prüfen und einmaligen Termin widerrufen | 4 | 3 | 105 | 0 | 0 USD |
| Sentry-Gruppe freigeben, danach zwei automatische Abfragen | 7 | 0 | 38 | 0 | 0 USD |

Die hier gemessenen Projekte nutzen Version 1 im Modus „Bis zum PR“ mit 2 USD als synthetischem Auftragslimit. Im Fall mit zwei Pflichtteilen vervollständigt der Testausführer beide ohne weiteren Klick. Die unabhängige Idee bleibt ohne Auftrag. Die Rückfrage setzt denselben Lauf genau einmal fort. Das Aufteilen und die abhängigen Aufträge verursachen mit 237 und 229 Aufrufen die meisten Browseranfragen. Das ist ein Messwert aus dem lokalen Test und keine Lastgarantie.

[automation-sentry.spec.ts](../e2e/automation-sentry.spec.ts) startet den Server auf einem zufälligen lokalen Port mit einer eigenen Datenbank im Arbeitsspeicher. [Die Testquelle](../apps/server/src/testing/sentry-browser.ts) beantwortet ausschließlich die beiden erwarteten Leseanfragen für Projekt und Gruppe. Die sieben Bedienhandlungen umfassen das Öffnen, vier Feldeingaben, die Freigabe und das erneute Öffnen nach dem Neuladen. Nach der Freigabe von Gruppe 33 für `build-40` erzeugen zwei Prüfungen genau einen Auftrag ohne Startklick. Der Test prüft den anschließenden Entzug der Freigabe außerhalb des Zählfensters. Die Beobachtung endet bei der Beauftragung. Einen produktiven Sentry-Zugang und einen echten Code-Fix setzt dieser Test nicht voraus.

[automation-tasks.spec.ts](../e2e/automation-tasks.spec.ts) prüft im Overlay und über den Direktlink den Wechsel zwischen Deutsch und Englisch, 390 und 1440 Pixel, Touch, Pause, Fortsetzung, Rückfrage, einmaligen Termin und Widerruf. [automation-journeys.spec.ts](../e2e/automation-journeys.spec.ts) prüft Formulare, eine veraltete Regelvorschau, die mobile Serie sowie die Quellen- und Teilaufgabenpfade. Der signierte Webhook liefert einen Entwurf. Die Person wählt vor der Beauftragung die Tätigkeit Recherche. Für die Serie ist eine zusätzliche Bestätigung erforderlich. Der Test lässt den ersten Termin in der Zukunft. Die Zeitsteuerung hat eigene Servertests.

Der zusätzliche [Browsertest für „Bereit“](../e2e/automation-tasks.spec.ts) aktiviert die Übernahme im Modus „Bis zum PR“ mit dem Testausführer `fake`. Das Projekt zeigt zuerst „nichts zu tun“. Der Test legt eine Code-Karte direkt in „Bereit“ an. Ohne manuelles Verschieben und ohne Startklick entsteht ein Lauf. Nach Neuladen zeigt die Statuszeile den Kartentitel. Der Test belegt den Start. Er verwendet keine echten Zugangsdaten und veröffentlicht keinen Pull Request.

Der [lokale Auslieferungstest](../apps/server/src/automation/release-pilot.test.ts) prüft separat die geschützte Integration und die Auslieferung mit dem simulierten Git-Anbieter und lokalen Adaptern. Er unterscheidet den gesunden Verlauf vom Rücknahmefall. Die Browserfahrten und die Tests der Anbietergrenzen sind getrennte Nachweise. Produktive Anbieter, kostenpflichtige Modelle, echte Nachrichten, öffentliche Deployments und ein produktiver Rollback bleiben offen.

## Lokal nachprüfen

Die Browserkonfiguration legt eigene Testdaten an und leert dafür das angegebene Verzeichnis. Verwende ein exklusives, entbehrliches Verzeichnis.

```sh
pnpm exec vitest run --maxWorkers=1 apps/server/src/automation/replay.test.ts apps/server/src/notify
pnpm exec vitest run --maxWorkers=1 apps/server/src/automation/release-pilot.test.ts
E2E_DATA="$(mktemp -d)" E2E_PORT=4471 pnpm exec playwright test --workers=1 e2e/automation-journeys.spec.ts e2e/automation-sentry.spec.ts e2e/automation-tasks.spec.ts e2e/notifications.spec.ts
```
