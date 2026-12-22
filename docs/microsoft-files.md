# OneDrive for Business und SharePoint

## Deutsch

1. [Microsoft Graph](graph.md) für die Instanz einrichten. Für OneDrive den eigenen Geschäfts- oder Schulspeicher mit `Files.Read` verbinden. Für SharePoint `Sites.Selected` und die konkrete Lesefreigabe an der Site erteilen. Site-ID und Bibliotheks-ID sind feste Bestandteile des Zugangs. Andere Sites und freigegebene Ordnerverknüpfungen bleiben gesperrt.
2. Unter **Einstellungen → Tickets, Wissen und Chat** den bestätigten Zugang und das Zielprojekt auswählen. Die beiden stabilen Kennungen in der Form `driveId:itemId` eingeben, keine Freigabe- oder Download-Adresse. Runlane ruft keine Ordnerliste ab.
3. In der Vorschau Titel, Fassung, Auszug und Projekt prüfen. Mit der Übernahme erhalten Projektmitglieder Titel, technische Referenz und Version. Der Agent der Karte darf den Text während eines aktiven Laufs lesen. Die Freigabe umfasst diese Fassung. Protokolle enthalten keine temporäre Download-Adresse.
4. Zum Aktualisieren dieselben Kennungen eingeben. Eine Umbenennung oder Verschiebung innerhalb der Bibliothek bleibt derselben Karte zugeordnet. Neue Versionen erneut prüfen. Nach einem Wechsel der Bibliothek sind eine neue Auswahl und Bestätigung nötig.
5. Über **Microsoft Graph** den Zugang widerrufen. Neue Abrufe und alte Freigaben sind damit gesperrt. Bereits übernommene Kartendaten und bereits an einen Agenten übertragene Inhalte bleiben bestehen.

Unterstützt werden UTF-8-Text, Markdown und CSV bis 80.000 Byte. Für SharePoint ist zusätzlich ein begrenzter DOCX-Leser unter Linux mit `/usr/bin/python3` verfügbar. Er verarbeitet nur den Hauptteil mit einfachem Text und Tabellen. Er folgt keinen Verweisen. Er öffnet keine Anhänge oder Makros. Größe des Archivs und der XML-Datei jeweils höchstens 2 MB, Textausgabe höchstens 80.000 Byte. Die Vorschau zeigt nur einen Auszug. Ohne den separaten Leser wird DOCX abgelehnt. Prozess- und Speichergrenzen ersetzen keine abgeschottete VM für nicht vertrauenswürdige Dokumente. Nur freigegebene Dokumente verwenden.

Lokale Gegenproben mit kontrollierten Anbieterantworten stehen in [graph-files.test.ts](../apps/server/src/flows/graph-files.test.ts). Echte Nachweise V21 und V22 stehen aus.

## English

Connect your work or school OneDrive with `Files.Read` or grant `Sites.Selected` and explicit read access to a single SharePoint site and library. Use **Settings → Tickets, knowledge and chat** and enter one `driveId:itemId` pair. Review the project, title, version and excerpt before confirming. No directory listing, sharing URL or download link is required.

The project sees the name, technical reference and version. Only a running agent on the linked card can read the approved file through this flow. A changed file, rename or move requires a new review. Reuse the same IDs for moves within a library. Revoke the account under **Microsoft Graph** to stop future reads. Revocation does not erase previously shared card data or agent outputs.

Supported formats are UTF-8 text, Markdown and CSV up to 80,000 bytes. On Linux with `/usr/bin/python3`, SharePoint can also extract basic DOCX body text and tables in a separate resource-limited process. The archive and main XML part are each limited to 2 MB and output to 80,000 bytes. Links, embedded objects, macros, headers and footers are excluded. Use trusted documents only. The reader is not a VM sandbox. Live checks V21 and V22 are pending.
