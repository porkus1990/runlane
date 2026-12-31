# Änderungen

[English](docs/en/changelog.md)

## Unveröffentlicht

- Zieht ein Repository zu einem anderen Besitzer um oder wird umbenannt, merkt Runlane das selbst und übernimmt die neue Adresse samt offener Pull Requests.
- Offene Karten, die noch einen Versuch bekommen, erscheinen als eingereiht statt als „Du bist dran“.
- Sicherheit: `ws` auf 8.23.4 angehoben (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525).
- Recherche- und Aktionskarten mit Terminal sowie ein neuer Versuch für offene Punkte gelten für jede Daueraufgabe, auch „bis zum Pull Request“.
- Wer „Automatisch“ wählt, bekommt als Voreinstellung die ganze Automatik: mergen, sobald die Tests des Agenten grün sind.
- Ein Merge-Konflikt geht sofort an den Agenten, auch solange Prüfungen von GitHub laufen.
- Merged Runlane selbst, wartet es nicht mehr auf die Prüfungen von GitHub. Es zählen die Tests des Agenten und die Prüfung durch einen zweiten Agenten; nur eine schon rote Prüfung geht zur Nacharbeit zurück.
- In solchen Projekten bekommen auch Recherche- und Aktionskarten Terminal und Repository, wenn sie es brauchen. Der Agent erledigt alles Erreichbare selbst und nennt nur noch, was wirklich ein Mensch tun muss.
- Karten mit offenen Punkten laufen von selbst weiter, wenn ihre Folgekarten fertig sind oder die Regeln des Projekts mehr erlauben.
- Nennt eine Karte ihr Repository in einer Zeile wie „Repository: app“, arbeitet der Agent dort. Folgekarten, die im falschen Repository gestartet sind, laufen von selbst im richtigen weiter.
- Während einer Pause der Automatik lassen sich Fragen beantworten und Freigaben erteilen; der Agent macht danach weiter. Ergebnisse, die während der Pause eintreffen, werden danach geprüft und nachgebessert.
- Verlangt ein Projekt die Freigabe durch eine zweite Person, merged Runlane auch die in einer Karte genannten Pull Requests nicht mehr selbst.
- Der Runner löscht die Arbeitsordner einer Karte, sobald sie gemergt oder erledigt ist, statt erst nach einem Tag ohne Änderung. Offene Änderungen werden vorher auf dem Branch gesichert.
- Jeder Lauf hat einen eigenen temporären Ordner. Nach dem Lauf beendet der Runner übrig gebliebene Prozesse wie Testdatenbanken und löscht den Ordner.
- Eine Karte mit Auftrag hat überall genau einen Zustand: auf der Kachel, in der Karte, unter „Braucht dich“, bei den Agenten und in der Planung. Er sagt in einem Satz, was los ist, und hebt genau einen nächsten Schritt hervor: „Mergen“, „Antworten“, „Entscheiden“, „Erledigt“ oder „Lauf ansehen“. Neu sind „Agent weitermachen lassen“ mit freiwilligem Hinweis und die Rückfrage, wenn „Erledigt“ einen laufenden Agenten abbricht oder ein Pull Request offen bleibt, auch beim Ziehen und bei mehreren Karten. Hilfe: „Automatik und Zustände“.
- Mit Automatik behebt der Agent die Befunde des Reviews auch dann selbst, wenn das Ziel der Pull Request ist. Danach zeigt die Karte „Bereit zum Mergen“. Folgekarten von Agenten werden ebenfalls abgearbeitet.
- Mit Automatik geht es nach einem Nutzungslimit, einem fehlgeschlagenen Hochladen oder einem abgebrochenen Lauf von selbst weiter. Nennt eine Karte mehrere Repositories, beginnt der Agent im Hauptrepository.
- In Projekten mit Automatik entscheiden Agenten selbst und fragen nur noch bei Geld, Recht, Datenlöschung, Außenwirkung und Unumkehrbarem.
- Die Automatik läuft weiter, wenn Projekteinstellungen geändert werden, nutzt die erlaubten parallelen Läufe und wählt bei mehreren Repositories das passende selbst.
- Karten, bei denen nur ein Mensch weiterkommt, zeigen „Du bist dran“ statt „Entscheidung nötig“.
- Neue Projektregel „Selbst mergen, sobald die Tests des Agenten grün sind“: Die Automatik läuft damit bis auf den Zielbranch durch, bessert bei Befunden und Konflikten selbst nach und schließt die Karte ab. Sie merged und schließt auch Pull Requests, die in einer Karte genannt sind.
- Eine geänderte Projektregel hält beauftragte Karten nicht mehr an, wenn die Automatik das ganze Projekt abarbeitet.
- Ein gemergter Pull Request schließt die Karte auch in der Automatik ab: Sie geht sofort nach „Erledigt“.
- Jede Karte mit offenem Pull Request hat einen Knopf „Mergen“, auf dem Board und unten in der Karte. Hat GitHub die Checks nicht gestartet, kann der Besitzer nach einem Hinweis trotzdem mergen.
- Automatik an heißt: Runlane arbeitet alle offenen Karten des Projekts von selbst ab, unabhängig von Spalte und Typ. Braucht eine „Aktion“ Codeänderungen, stellt Runlane sie um und macht weiter. Fehlende Kriterien halten eine Karte nicht mehr an, wenn kein Vorschlag möglich ist.
- Auch eine nur teilweise erledigte Code-Aufgabe endet mit einem Pull Request. Er nennt oben, was noch fehlt. Eine sofort folgende Nachbesserung lässt den Pull Request nicht mehr von der Karte verschwinden.
- Tests eines Projekts dürfen in eigene Repositories im temporären Ordner pushen; alle anderen Ziele bleiben für Agenten gesperrt.
- Runner arbeiten auch in der Automatik wieder für alle Projekte. Ein eigener Runner je Projekt ist nicht nötig.
- Ist die Auftragsautomatik eines Projekts an, nimmt Runlane die Code-Karten aus „Bereit“ selbst, eine nach der anderen. Über dem Board steht, woran es arbeitet oder warum nichts läuft.
- Kein eingetragenes Budget bedeutet überall keine Kostengrenze: Die Auftragsautomatik startet auch ohne Budget, und Läufe mit Claude Code oder Codex halten nicht mehr bei 5 USD an. Beim Agent SDK, das nach Verbrauch abrechnet, bleibt diese Grenze.
- Über dem Startknopf steht in einem Satz, was der Agent nach dem Start tut; eine „Aktion“ lässt sich dort auf „Code“ umstellen. Verteilt ein Agent die Arbeit auf Folgekarten, bleibt die Karte offen, zeigt die Folgekarten oben und wird von selbst erledigt, sobald alle fertig sind. Das Ergebnis steht auch auf erledigten Karten oben. Braucht eine „Aktion“ Codeänderungen, sagt der Agent das, statt Karten anzulegen.
- Der Hauptknopf einer Karte folgt ihrem Stand: „Änderungen prüfen“ nach einem fertigen Lauf, „Als erledigt markieren“ für Ergebnisse ohne Code und Karten, die auf dich warten, „Erneut starten“ nach einem Abbruch. Von vorne beginnt eine fertige Karte nur noch unter „Weitere Optionen“ mit Rückfrage. Neu: „Von Agent prüfen lassen“. Von GitHub nicht gestartete Checks (Zahlung, Ausgabenlimit) heißen „nicht gelaufen“ statt „rot“, lösen keine Nacharbeit aus und hindern bei grünen Tests des Agenten nicht am Abnehmen.
- „Abnehmen und mergen“ auf der Prüfseite mergt den Pull Request und schließt die Karte in einem Schritt, mit Rückfrage. Hat GitHub die Checks nicht gestartet, genügen die grünen Tests des Agenten für genau diesen Commit. „Nur Karte abschließen“ gibt es weiter in der Rückfrage.
- Startet der Besitzer eine Karte nach einem abgebrochenen oder fehlgeschlagenen Lauf von Hand neu, läuft sie sofort; die Prüfung „Externe Aktion“ gilt nur noch für automatische Wiederholungen, andere Mitglieder und Plugin-Aufrufe wie E-Mails.
- Modellwahl „Automatisch“ nimmt für Claude ohne passende Regel Sonnet statt des ersten Modells der Liste. Nach einem sofort abgelehnten Nutzungslimit muss nichts mehr geprüft werden, und mit einem anderen Modell startet der neue Lauf sofort.
- Importierte Karten zeigen zuerst, was zu tun ist oder worum es geht; der ausführliche Text der Quelle ist eingeklappt.
- Git-Board-Dateien: Beim Zurückschreiben bleibt die Datei Zeichen für Zeichen erhalten, nur die wirklich geänderte Stelle wird angefasst.
- Wird eine Verknüpfung zweiseitig geschaltet (oder Zuordnung bzw. Quelle geändert), gehen die Abweichungen sofort an die Quelle und stehen bis dahin an der Karte. Umbenannte Boards erzeugen weder ein zweites Projekt noch einen Fehler, auch kleine; Karten von Plugin-Quellen werden nach neuem Anlegen der Quelle wiedererkannt.
- Abgleich nachgebessert: Git-Board-Dateien verschieben eine Karte nur, wenn sie dort mit dem gesendeten Status gelesen wird; unlesbare Karten verhindern das Erkennen gelöschter nicht mehr; eine umbenannte Board-Datei behält Projekt und Verknüpfung; Pull Requests, die ohne Merge geschlossen werden, fallen nach etwa einer Minute auf; im Import meldet der Issue-Abgleich geschlossene Issues bekannter Karten.
- Runlane ist beim Abgleich das führende Board (neue Konfliktregel `runlane_leads`, Standard): Änderungen der Quelle an vorhandenen Karten werden zu Hinweisen, die man übernimmt oder verwirft; Übernehmen startet nie einen Lauf; lokale Änderungen gehen zurück (bei beidseitig geändertem Feld erst nach der Entscheidung, der Status gehört Runlane), was nicht ankommt, steht an der Karte; in Runlane Archiviertes bleibt auch nach neuem Verknüpfen weg. Verknüpfungen mit der bisherigen Standardregel `manual` werden umgestellt (Migration 0013).
- Der Issue-Abgleich läuft jetzt über den Sync-Motor (`RUNLANE_ISSUE_SYNC_ENGINE=0` behält den alten Dienst, veraltet). Er prüft in Sekunden auf Neues, auch bei GitHub-App-Verbindungen; von Hand pausierte Links bleiben pausiert.
- Neue Verknüpfungen sind zweiseitig, wenn der Konnektor schreiben kann und die Zuordnung schreibbare Felder hat.
- Git-Board-Dateien: eine wieder geöffnete Karte kommt in ihre frühere Spalte; Löschen lässt sich ausdrücklich weitergeben; wartende und ohne Merge geschlossene Pull Requests werden erkannt, ein abgelehnter Branch wird nicht wiederverwendet.
- Abgleich: nur geänderte Boards laufen, eine Pause bleibt auch während eines Laufs bestehen, Quellen und Links mit Fehler erholen sich von selbst.
- Abgleich in Sekunden: Neues aus Git-Board-Dateien erscheint ohne Warten auf den Zeitplan, lokale Änderungen an zweiseitig verknüpften Karten gehen nach kurzer Ruhe zurück. `RUNLANE_SYNC_PROBE_SECONDS` (Standard 10, `0` = aus) stellt das Prüfen ein.
- Ohne Netz zeigt Runlane sofort einen Hinweis mit den wartenden Änderungen und warnt vor dem Schließen. Ein noch nicht gesendeter Kommentar bleibt auch nach dem Schließen des Tabs erhalten und wird beim Senden nicht doppelt gespeichert.
- „Alle Projekte“ zeigt am Handy die vier Zustände als Reiter; jede Spalte lädt zuerst 50 Karten.
- Änderungen eines Laufs lassen sich direkt in Runlane ansehen, auch bei lokalen Repositories mit Branch und Merge-Befehl; Kommentare zu einzelnen Zeilen starten gemeinsam einen Folgelauf.
- Bilder und Dateien an Karten: per Knopf, Ziehen oder Einfügen (PNG, JPEG, WebP, GIF, PDF, Text; 10 MB je Datei, 20 je Karte). Läufe mit Repository bekommen die Dateien, ohne dass sie in Commits landen. Eigene Runner müssen dafür aktualisiert werden.
- Wartende Karten nennen den Grund (Projektgrenze mit blockierender Karte, globale Grenze, Runner belegt); die Zahl gleichzeitiger Läufe je Projekt ist einstellbar (1 bis 10, Standard 1).
- Kann ein Lauf nicht starten, nennt die Karte den Grund (Repository-Ordner fehlt, Tageslimit); beim Verknüpfen warnt Runlane vor einem fehlenden Ordner oder fehlenden Git-Repository.
- Projekte lassen sich in der Oberfläche umbenennen, beschreiben, archivieren, zurückholen und löschen. Projekte mit offenem Lauf lassen sich nicht archivieren (409 `board.project_busy`).
- Das Archiv eines Projekts lässt sich anzeigen, durchsuchen und wiederherstellen; nach dem Archivieren gibt es „Rückgängig“.
- Die Suche findet auch Kommentare und lässt sich mit den Pfeiltasten bedienen. Die Datenbank wird beim Start einmalig ergänzt (Migration 0009).
- Boardfilter stehen in der Adresse, zeigen die Trefferzahl und lassen sich zurücksetzen.
- Die Seite „Agenten“ hat die Reiter „Aktiv“, „Verlauf“ und „Runner“; Mitglieder sehen die ersten beiden. Sprache und Darstellung stellen alle Nutzer selbst ein; fehlender Projektzugriff wird benannt.
- Code-Läufe ohne Änderung sagen das auf der Karte und am Lauf.
- Behoben: Status abgebrochener Läufe, falsche Meldung „Zugriff entzogen“, „Demo zurücksetzen“ außerhalb der Demo, Anmeldeseite trotz Anmeldung, Kontrast auf der Importseite im dunklen Design.
- Einem arbeitenden Agenten lassen sich Hinweise geben: „Danach berücksichtigen“ startet nach dem Lauf einen Folgelauf, „Jetzt umsteuern“ unterbricht und setzt mit dem Hinweis fort. Bei echten Ausführern bestätigt der Besitzer mit dem Klick, dass ein begonnener Befehl schon gewirkt haben kann; steuert jemand anderes um, gibt der Besitzer die Fortsetzung unter „Braucht dich“ frei (Migration 0010).
- Einrichtung: Ein gerade verknüpftes Repository wurde manchmal noch kurz als fehlend angezeigt.
- Fälligkeit ist sichtbar: Datum auf der Kachel, „Überfällig“ in Rot mit Text, Filter „Überfällig“ und „Diese Woche“, Bereich „Überfällig“ auf der Übersicht; das Datumsfeld steht jetzt bei den Auftragsdetails.
- Mehrere Karten auf einmal: auswählen, verschieben, Priorität setzen, Label hinzufügen oder entfernen, archivieren mit Rückgängig. Eine Sammelaktion startet nie einen Lauf.
- Karten und Projekte aus dem Archiv holen startet keinen Lauf mehr, dessen einmaliger Termin inzwischen verstrichen ist.
- Karten lassen sich an Personen des Projekts geben, mit Initialen auf der Kachel und dem Filter „Meine Karten“. Jedes Konto verbindet unter „Konto“ eigene Geräte und wählt „nur meine Karten“, „alle meine Projekte“ oder „aus“. Bereits verbundene Geräte gehen beim Update an den Besitzer (Migration 0011).
- Meldungen von Runlane an Karten und im Laufprotokoll erscheinen in der eigenen Sprache. Die Sprache der Benachrichtigungen ist einstellbar (Vorgabe Deutsch). Neue Projekte bekommen Spaltennamen in der Sprache der anlegenden Person (Migration 0012).
- Meldet der Agent, dass noch etwas offen ist, steht der Lauf gelb auf „Nicht abgeschlossen“ und nennt unter „Das fehlt noch“, was fehlt; Rot heißt nur noch, dass der Lauf gescheitert ist. Ein ausgeführter freigegebener Plan gilt als erledigt, auch wenn Folgekarten offen bleiben.
- Abgleich mit dem Personal Cockpit: Karten mit „wann“ (zurückgestellt) landen unter „Ideen“ statt unter „Wartet auf dich“, auch wenn sie einer Person zugeordnet sind. Bestehende Quellen behalten ihre gespeicherte Regel.
- Zuerst alle Runner auf 0.7.0 aktualisieren, danach den Server ([Hinweis](docs/upgrade.md#runner-vor-server-aktualisieren)). Ältere Runner arbeiten weiter, zeigen aber keine Änderungsansicht, erhalten keine Anhänge und melden sich nur auf Deutsch.

## 0.1.0-alpha.4 – 2026-12-24

Erste veröffentlichte Version seit 0.1.0-alpha.1. Sie enthält auch die Änderungen der lokalen Kandidaten alpha.2 und alpha.3 (Abschnitte unten).

**Vor dem Update** ([Aktualisieren und zurückkehren](docs/upgrade.md)):

- Sicherung samt Tresorschlüssel anlegen. Die Datenbank wird beim Start umgestellt; der Rückweg geht nur mit dieser Sicherung.
- Zuerst alle Runner auf 0.6.0 aktualisieren, danach den Server ([Hinweis](docs/upgrade.md#runner-vor-server-aktualisieren)).
- Der eingebaute Runner ist standardmäßig aus, und bestehende Sitzungen werden beendet ([Umstieg und Teamzugriff](docs/enterprise.md)).
- Eine eigene `docker-compose.override.yml` an den Dienstnamen `runlane` anpassen ([Umbenennung](docs/umbenennung.md#bestehende-compose-installation)).
- Bereits aktivierte Plugins einmal bestätigen; in Projekten mit weiteren Mitgliedern Plugin-Werkzeuge freigeben ([Hinweis](docs/upgrade.md#plugin-freigabe-je-projekt)).

Fertige Images gibt es zu dieser Version nicht; Server und Worker werden aus dem Quelltext gebaut (`docker compose up --build`).

**Änderungen:**

- Nach drei echten Durchläufen (Issue, Agent, Pull Request, Merge) behoben: „Kriterien vorschlagen“ endete mit einem Serverfehler; der Karten-Link im Pull Request zeigt jetzt auf die öffentliche Adresse (`RUNLANE_PUBLIC_URL`); Agenten können auch auf Rechnern ohne Git-Identität committen. Runner aktualisieren.
- Pull Requests aus GitHub-Issues schließen ihr Issue beim Merge (`Closes #…` statt `Refs #…`).
- Projekteinstellungen: nur noch ein Feld für das Tagesbudget. Die Prüfseite zeigt das Testergebnis in einer Zeile, die Ausgabe ist aufklappbar.
- Behoben: Karten im Übungsmodus öffnen sich wieder, Antwort-Knöpfe bei Rückfragen sind lesbar, und das Startpaket ist wieder klein
- Dunkles Farbschema mit Umschalter „System / Hell / Dunkel“ (Einstellungen → Darstellung und Sprache, je Browser gespeichert, Standard System). Kartennummern und andere kleine graue Texte sind kontrastreicher.
- Der Server beendet sich auch dann zügig, wenn ein Browser eine Verbindung auf Vorrat offen hält
- „Braucht dich“ wird auch in der schmalen Seitenleiste mit zweistelligem Zähler nicht mehr abgeschnitten.
- Hilfe: automatische Nacharbeit, Prüfung mit Befunden, Kriterien-Vorschläge und Verbindungsverlust erklärt.
- Projekteinstellungen: Der Besitzer gibt Plugin-Werkzeuge und Verbindungen jetzt auch in der Oberfläche frei.
- Skript `scripts/migrate-compose-override.mjs` stellt eine eigene `docker-compose.override.yml` auf den neuen Dienstnamen um (Probelauf als Standard).
- Integrationen: Jeder Dienst ist sichtbar als „geprüft“ (mit echtem Konto nachgewiesen) oder „experimentell“ gekennzeichnet.
- Hilfe: Englisch entspricht inhaltlich dem Deutschen; neu erklärt sind Abgleich, Token-Ablauf, Schlüsselreichweite, Sitzungen, Aufbewahrung, Projektgrenzen und Plugin-Freigabe.
- Kleineres Startpaket: nur noch die gewählte Sprache wird geladen, das Bild der Übersicht ist eine eigene Datei (255 kB auf 157 kB plus 47 kB Sprachdatei, gzip).
- Bestätigungen in Team und Abgleich nutzen denselben Dialog wie der Rest der Oberfläche.
- Die Kartenansicht zeigt Prüfbefunde, die Bewertung der Akzeptanzkriterien, rote Tests oder CI, verlorene Verbindungen und geschätzte Kosten; Kriterien lassen sich vorschlagen und übernehmen.
- Suche in Karten und Läufen über einen Volltextindex (auch Abnahmekriterien), schnellere Freigabeliste und Kartendetails. Die Datenbank wird beim Start einmalig ergänzt (Migration 0008).
- Plugin-Werkzeuge mit Verbindungen brauchen in Projekten mit weiteren Mitgliedern die Freigabe des Besitzers (`PUT /api/projects/:id/plugin-grants`). Ohne Freigabe sind sie dort gesperrt ([Hinweis](docs/upgrade.md#plugin-freigabe-je-projekt)).
- Plugin-Aufrufprotokolle werden nach 30 Tagen und mit ihrem Projekt gelöscht; Datenbankdateien sind nur noch für den Besitzer des Prozesses lesbar.
- Übersicht: Karten, die nur warten, stehen getrennt von „Braucht dich“; die API meldet je Projekt, ob Karten angelegt werden dürfen.
- Übersicht und Diagnose melden eine Abgleichquelle, die seit mindestens zwei Intervallen und einer Stunde keinen Erfolg hatte (Name, letzter Erfolg, Grund, Link).
- „Braucht dich“ (früher Posteingang) zeigt nur Rückfragen, Freigaben, Fehler, blockierte Starts und fertige Prüfungen. Wartende Karten stehen zugeklappt darunter und zählen nicht.
- Runner entfernen Worktrees erledigter Karten nach einem Tag (offene Änderungen werden vorher auf dem Branch gesichert) und pflegen Spiegel wöchentlich mit `git gc`. Runner aktualisieren.
- Planaufgaben können an echte Agenten vergeben werden: ohne striktes Budget mit weicher, nicht garantierter Kostengrenze aus der Schätzung. Läufe, die nur Tokens melden, bekommen geschätzte Kosten (`usage.cost_estimated`).
- Vor einer Nacharbeit wird der aktuelle Zielbranch in den Karten-Branch gemergt; Konflikte löst der Agent, Ungelöstes wird nicht veröffentlicht, sondern auf `runlane-rescue/…` gesichert (`merge_conflict`). Runner aktualisieren.
- Der Agent beantwortet jedes Akzeptanzkriterium (erfüllt, nicht erfüllt, unklar); Offenes wird deutlich genannt, nichts automatisch abgehakt. `POST /api/cards/:id/criteria/suggest` lässt Kriterien vorschlagen.
- Die automatische Prüfung sieht den Code: Sie checkt den Head-Commit des geprüften Laufs nur lesend aus, bekommt Diff und Testausgabe und schreibt Befunde in die Ursprungskarte; optional startet `defaults.review_rework` eine Nacharbeit. Runner aktualisieren.
- Rote Tests starten eine automatische Nacharbeit (Projekteinstellung, 0 bis 5 Runden, Standard 2), rote CI nur auf Wunsch (Standard aus), danach steht „Tests rot“ an der Karte. Von Menschen ausgelöste Nacharbeit zählt nicht mehr gegen das Tageslimit der Karte.
- „Erneut“ gibt dem Agenten den vorherigen Versuch mit (Grund, Zusammenfassung, Dateien, Testausgabe); gespiegelte GitHub-/GitLab-Kommentare stehen als fremder Text im Auftrag.
- Fehler vor dem Agentenstart werden bis zu dreimal wiederholt, Konfigurationsfehler nicht; Nutzungsgrenzen (`usage_limit`) setzen nach der Rücksetzzeit fort, wenn nichts veröffentlicht sein kann. Runner aktualisieren.
- Eine verlorene Runner-Verbindung beendet Läufe nicht mehr nach 90 s: erst ein Hinweis, endgültig nach `RUNLANE_RUNNER_GRACE_MIN` (Standard 30 Minuten). Ein später gemeldeter Erfolg desselben Runners wird übernommen, wenn kein Folgelauf existiert.
- Das Tagesbudget eines Projekts (`daily_budget_micros`) hält neue Läufe auch ohne strikten Modus zurück; die Übersicht nennt den Grund (`project_budget`).
- Kommentare über die API sind nur noch normale Kommentare (`board.comment_kind`); Antworten auf Rückfragen gehen an den Lauf. Lehnt der Server den Folgelauf ab, bleiben Frage oder Freigabe offen.
- Ein Board je Projekt und eines für alle Projekte mit Ziehen und Filtern; Seitenansicht und Vollseite einer Karte zeigen dieselben Abschnitte und Aktionen; Mitglieder mit Bearbeitungsrecht können Aufgaben anlegen.
- Lange Titel nehmen auf Kacheln höchstens drei Zeilen ein; beim Import schlägt die Vorschau einen kürzeren Titel vor, das Original bleibt in der Beschreibung.
- Ändern zwei Stellen dasselbe Feld einer Karte, wird nichts mehr überschrieben: Die Oberfläche zeigt beide Fassungen zum Wählen oder Zusammenführen (API: `expected` bei `PATCH /api/cards/:id`).
- Eingaben an Karten gehen nicht mehr verloren: Fehlgeschlagene Speicherungen und Neuladen behalten den Text, Dialoge fragen vor dem Verwerfen, Ladefehler blenden die Daten nicht mehr aus, und die Live-Verbindung erholt sich nach Proxy-Fehlern.
- Eine Karte kann ihr Repository aus dem Projekt wählen. Der Runner meldet Werkzeuge, die er vermisst; verbindlich sind nur die Pflichtwerkzeuge des Projekts.
- Checklisten behalten beim Abhaken den Tastaturfokus.
- Browsertests laufen mit `make e2e-parallel` in drei Teilen gleichzeitig. Commits brauchen eine GitHub-noreply-Adresse.
- Abgleich mit anderen Systemen: Quellen (Git-Issues, Board-Dateien in Git, Konnektoren als Plugin) liefern Boards, die je Verknüpfung nur lesend oder in beide Richtungen mit Projekten abgeglichen werden, mit Zuordnung, Konfliktliste, Probelauf und Webhooks. Nichts startet von selbst, nichts wird still überschrieben. Der Issue-Abgleich lässt sich mit `RUNLANE_ISSUE_SYNC_ENGINE=1` auf den neuen Motor umstellen (Standard aus). Siehe [Sync](docs/sync/README.md).
- Keine Doppelausführung: Zuteilungen tragen eine Epoche, ein Runner ohne Serververbindung beendet seine Agenten selbst, Meldungen liegen bis zur Bestätigung dauerhaft in `outbox.jsonl`. Verwaiste Agent-Prozesse werden beim Start beendet, Worktrees gegen parallele Läufe gesperrt. **Runner vor dem Server aktualisieren** ([Hinweis](docs/upgrade.md#runner-vor-server-aktualisieren)).
- Runner: Mindestplatz und optionale Quote, Aufräumen alter Worktrees und Mirrors, optionale Grenzen für Agentenprozesse, „abgebrochen“ erst wenn die Prozessgruppe weg ist.
- Kosten, Token und Schritte: Der Server stoppt laufende Läufe beim Überschreiten, dazu Projektbudget und Obergrenzen je Projekt. Wartende Läufe verfallen nach 14 Tagen. Warteschlange nach Priorität und reihum über Projekte, begrenzte Wiederholung vorübergehender Fehler.
- Konten: Passwortregeln und Reset-Link, Schutz vor Fehlversuchen, Leerlauf-Ende und Sitzungsliste, Mitglieder entfernen, anonymisieren und exportieren, optionales Vieraugenprinzip, erweiterte OIDC-Prüfungen.
- Tokens und Schlüssel: Neue API-Tokens laufen ab, Rate-Limit je Token, globale Schreibrechte nur mit Bestätigung des Besitzers; Schlüssel lassen sich auf Projekte begrenzen; Geheimnisse aus Dateien (`<NAME>_FILE`).
- Einmal-Worker: Token je Lauf, `worker.sh` liest es aus einer Datei (`RUNLANE_WORKER_TOKEN_FILE`) statt von der Standardeingabe, verlangt ein per Digest festgelegtes Image, Netzregeln mit Beispiel-Proxy, Zeitlimit und Aufräumskript.
- Plugins starten mit bereinigter Umgebung und Prüfsumme des Codes; bereits aktivierte Plugins einmal bestätigen. Erlaubte Quellen lassen sich festlegen.
- Container gehärtet (schreibgeschützt, Ressourcengrenzen), `GET /ready`, geordnetes Beenden, Downgrade-Schutz. `backup.sh` verlangt `RUNLANE_SIGNING_KEY`, `restore-check.sh` `RUNLANE_VERIFY_KEY`.
- Browser und Netz: HSTS und weitere Schutz-Header, Herkunftsprüfung gegen `RUNLANE_PUBLIC_URL` und `RUNLANE_ALLOWED_ORIGINS` (weitere Adressen dort eintragen), ausgehende Aufrufe an die geprüfte IP gebunden.
- Betrieb: Aufbewahrungsfristen, Zustellprotokoll für Benachrichtigungen, mehr Kennzahlen und Alarme, Request-ID in Logs, Seitenweise Listen, große Boards, Lasttest, Überlappungsregel für Zeitpläne.
- API unter `/api/v1` mit OpenAPI-Vertrag; `/api/...` bleibt als veralteter Alias. `GET /api/runs` und `/api/cards` liefern seitenweise.
- Umbenennung Werkbank → Runlane: `RUNLANE_*`, `@runlane/*`, Compose-Dienst `runlane`, `runlane-runner.mjs`. Alte Namen bleiben übergangsweise gültig; eine eigene `docker-compose.override.yml` muss angepasst werden ([Umbenennung](docs/umbenennung.md#bestehende-compose-installation)).
- CI: Lizenz-, Bündel- und Coverage-Prüfung, Upgrade-Test; Unit- und Browsertests laufen als eigene Jobs gleichzeitig. Release-Workflow für Versions-Tags.

## 0.1.0-alpha.3 · Lokaler Kandidat

- Runner 0.5.0 und plattformspezifische Starter. Für GitHub App und Berechtigungsprüfungen alle Runner aktualisieren.
- Durchsuchbare Einstellungen, projektabhängige Aktionen im Posteingang, kleinere Seitenabrufe und separat geladene Ansichten.
- GitHub App, n8n, Ticketabgleich, versionsgebundene Wissensquellen, Antworten im Chat und externe Alarme. Anbieterprüfung bisher mit Testdaten.
- Zusätzliche Sicherungen vor wiederholtem Versand sowie nach fehlgeschlagenen oder unterbrochenen CLI-Läufen.

## 0.1.0-alpha.2 · Lokaler Kandidat

- Der eingebaute Runner ist standardmäßig aus. Vor der Migration [Umstieg und Teamzugriff](docs/enterprise.md) lesen. Das Upgrade beendet bestehende Sitzungen.
- Projektrollen, projektgebundene Tokens, SSO, widerrufbare Sitzungen und Sandbox für Plugin-Seiten.
- Einmal-Runner, Metriken und Alarmregeln, externer Backup-Test und signierte Herkunft im Kandidatenworkflow.

## 0.1.0-alpha.1

- Projektboards mit Karten für Code, Recherche und Aktionen, Abhängigkeiten und Rückfragen.
- Eingebauter Runner und Remote-Runner mit separaten Git-Worktrees für Code-Aufgaben.
- Git-Anbindungen, Pull Requests und Statusanzeigen für Läufe.
- Plugins für Gmail und Google Kalender mit Freigaben.
- Lokaler Docker-Betrieb, Backup und Wiederherstellung.
- Direkter GitHub-Merge aus der Karte mit Vorschau und Bestätigung.
- Ausführerauswahl mit Runner-Status und Prüfung der ChatGPT-Anmeldung beim eingebauten Runner.
- Kompakte Board-Ansicht und mobile Navigation zwischen Spalten.
- Der Cockpit-Import erkennt persönliche Zuweisungen anhand einzelner Namen, auch mit dem Zusatz „kurz“. Unbekannte einteilige Agentennamen können dabei als Person gelten.
- Übersicht mit Posteingang, Laufstatus, gemeldeten Tageskosten und projektübergreifender Aufgabenerstellung.
- Globale Suche mit lokalen Favoriten sowie Agentenverwaltung mit durchsuchbarem Laufverlauf.
- Karten mit Schnellaktionen, Agentenprofilen, Teilaufgaben und optionalem Prüfbericht nach erfolgreicher Umsetzung.
- Projektvorlagen für Agentenregeln in Flutter-, Web-, Backend- und Unreal-Engine-Projekten.
- GitHub-Dateivergleich und allgemeine PR-Kommentare in der Karte.
- Lauf unterbrechen und mit einer neuen Anweisung in einem Folgelauf fortsetzen.

- Deutsche und englische Oberfläche und Hilfe, lokale Demo und Systemdiagnose.

Vor dem Update die passende Sicherung und den Master-Key außerhalb des Volumes verwahren. Der [Rückweg](docs/en/upgrade.md) benötigt die vorherige Version und die zugehörige Sicherung. [Funktionsstand und offene Nachweise](docs/alpha-status.md).
