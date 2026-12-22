# Delegierter Microsoft-Graph-Zugang

Der Betreiber schaltet den Adapter mit `WERKBANK_GRAPH_ENABLED=1` frei. Die App benötigt eine HTTPS-Origin. Für lokale Entwicklung ist `http://localhost` zulässig. Im Bereich **Einstellungen → Microsoft Graph** steht die genaue Umleitungs-URI mit dem Pfad `/api/graph/callback`. In Microsoft Entra wird diese URI als Web-Umleitung einer mandantenbezogenen App registriert. Der Runlane-Besitzer gibt je Verbindung die Anwendungs-ID, Mandanten-ID, Objekt-ID des Microsoft-Benutzers und den geheimen Clientschlüssel ein. Bei SharePoint gehören die zusammengesetzte Website-ID und Bibliotheks-ID fest zur Verbindung.

Die Verbindung beginnt ohne Fachberechtigungen. Der Besitzer kann einzeln zustimmen und sieht die effektiv erteilten Berechtigungen. Falls die Entra-Richtlinie eine Adminzustimmung verlangt, erteilt ein zuständiger Entra-Administrator diese im vorgesehenen Testmandanten. Für SharePoint benötigt die delegierte Berechtigung zusätzlich eine Lesefreigabe für die konkrete Website. Runlane kann bei fehlender Freigabe weder die Verbindung abschließen noch die Website lesen.

| Dienst | In Runlane verfügbare delegierte Freigaben |
|---|---|
| Outlook Mail | Lesen mit `Mail.Read`, Entwürfe mit `Mail.ReadWrite`, Versand mit `Mail.Send` |
| Outlook-Kalender | Lesen mit `Calendars.Read`, Schreiben mit `Calendars.ReadWrite` |
| OneDrive | Lesen mit `Files.Read` |
| SharePoint | Lesen mit `Sites.Selected` auf der festgelegten Website und Bibliothek |

Die Einwilligung verwendet zusätzlich `openid`, `offline_access` und `User.Read`. Der erste Zugriff prüft die signierten Mandanten- und Benutzerclaims und die delegierte Microsoft-Graph-Identität von `/me`. Mandantenspezifische Token-Endpunkte und der Abgleich der Graph-Benutzer-ID binden auch Erneuerungen an die ursprüngliche Identität. Der Anbieter muss die angeforderte Berechtigung tatsächlich zurückmelden. Der Tresor speichert Clientschlüssel und Erneuerungstoken verschlüsselt. Zugriffstoken bleiben im Serverspeicher. Die Microsoft-Verbindung kann weder als generisches Geheimnis noch über Plugin-Platzhalter aufgelöst werden.

**Lokal trennen** löscht das Erneuerungstoken dieses Dienstes, macht alte Einwilligungsanfragen ungültig und lässt andere Verbindungen bestehen. Der Besitzer kann erneut zustimmen. Microsoft-seitige Zustimmung und Standortzuweisungen verwaltet ein berechtigter Entra-Administrator. Das Abschalten des Flags blockiert neue Graph-Zugriffe und lässt die gespeicherten Angaben und die lokale Trennfunktion erreichbar. Die Runlane-Anmeldung verwendet ihren bestehenden Ablauf.

Der Adapter deckt die Funktionsbereiche Verbindung prüfen, erteilte Rechte auswerten, gezielten Graph-Zugriff ermöglichen und Dienst lokal trennen ab. Einstellungen und Einwilligungsstatus stehen auf Deutsch und Englisch zur Verfügung. Beim OAuth-Austausch und bei der Identitätsprüfung werden keine automatischen Wiederholungen ausgelöst. Die Graph-Datenendpunkte verwenden Version `v1.0`. Bei HTTP 429 wird die Anbieterwartezeit, sofern als Sekundenzahl übermittelt, in der API-Antwort weitergegeben. Anwendbare Microsoft-Kontingente richten sich nach Dienst, Mandant und Aktion. Der Adapter speichert weder Nachrichten noch Dateien oder Zugriffstoken.

- [Microsoft Identity Platform · Authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
- [Microsoft Identity Platform · ID token claims](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference)
- [Microsoft Graph · Berechtigungsreferenz](https://learn.microsoft.com/en-us/graph/permissions-reference)
- [Microsoft Graph · Ausgewählte Berechtigungen](https://learn.microsoft.com/en-us/graph/permissions-selected-overview)
- [Microsoft Graph · Get user](https://learn.microsoft.com/en-us/graph/api/user-get?view=graph-rest-1.0)
- [Microsoft Graph · Get drive](https://learn.microsoft.com/en-us/graph/api/drive-get?view=graph-rest-1.0)
- [Microsoft Graph · Throttling](https://learn.microsoft.com/en-us/graph/throttling)

Die lokale Voreinstellung bleibt deaktiviert. Für die spätere Anbieterprüfung V18 sind eine freigegebene Entra-Test-App, registrierte Testumleitung und synthetische Testkonten mit isoliertem Postfach, Kalender und Dokumentbibliothek erforderlich.
