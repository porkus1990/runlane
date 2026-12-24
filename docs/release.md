# Release-Prozess

[English](en/release.md) · [Aktualisieren und zurückkehren](upgrade.md) · [Mitarbeit und CI](../CONTRIBUTING.md#ci-übersicht)

Ein Release entsteht aus einem Tag `v<Version>` auf einem Commit, der in `main` enthalten ist. Der Workflow
[`release.yml`](../.github/workflows/release.yml) prüft, baut, scannt und legt einen **Entwurf** an. **Veröffentlichen
tut allein der Maintainer**, per Hand. Der Workflow läuft nie bei Pull Requests, nie bei Branches und braucht keine
Geheimnisse außer dem automatischen `GITHUB_TOKEN`.

## Ablauf in Schritten

1. **Version anheben:** `version` in der `package.json` im Wurzelordner und in `apps/server/package.json` setzen (ohne
   `v`, zum Beispiel `0.2.0` oder `0.2.0-alpha.1`), danach das OpenAPI-Dokument neu erzeugen (`pnpm openapi:generate`).
   `release:check` vergleicht beide; die Version wird als Image-Label `org.opencontainers.image.version` übernommen.
2. **Changelog abschließen:** Den Abschnitt in `CHANGELOG.md` und `docs/en/changelog.md` auf `## <Version>` oder
   `## <Version> – JJJJ-MM-TT` umbenennen (nicht mehr „in Vorbereitung“) und neue Funktionen, Umgebungsvariablen,
   Migrationen und nötige Schritte beim Update nennen. Regeln unten.
3. **Lokal prüfen:** `pnpm install --frozen-lockfile && pnpm build && pnpm release:check <Version>`. Das Skript
   prüft Version, Changelog-Abschnitt, Migrationen (nur vorwärts, auch gegen den vorigen Release-Tag), unveränderte
   Lockdatei, sauberen Arbeitsbaum und Geheimnisse in versionierten Dateien und im Runner-Bündel. Alles muss
   `ok` zeigen. Zusätzlich die üblichen Prüfungen (`pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`).
4. **Änderung auf `main` bringen** (Pull Request, Review, Merge). Der Release-Commit muss in `main` liegen; sonst bricht
   der Workflow ab.
5. **Tag setzen und pushen:** `git tag -s v<Version> -m "v<Version>"` (signiert, wenn ein Schlüssel eingerichtet ist,
   sonst `-a`) und `git push origin v<Version>`. Das löst den Workflow aus. Der Tag muss genau `v` plus die Version aus
   der `package.json` sein.
6. **Lauf beobachten:** Reiter „Actions“, Workflow „Release“. Jobs: `checks` (Typen, Lint, Workflow-, Lizenz-,
   Bündelprüfung, Tests mit Coverage, Build, `release-check`), `build` (beide Images, Trivy, SBOM, `SHA256SUMS`),
   `publish` (nur bei `RELEASE_PUBLISH=true`), `release` (Entwurf).
7. **Entwurf prüfen:** Unter „Releases“ erscheint ein Entwurf mit Changelog-Text, Image-Verweisen, Prüfhinweisen,
   Rückweg-Hinweisen und den Dateien `runlane-runner.mjs`, `server.spdx.json`, `worker.spdx.json`, `SHA256SUMS`. Bei Version mit
   `-` ist er als Vorabversion markiert. `sha256sum -c SHA256SUMS` ausführen, Text lesen, Verifikation (unten) probieren.
8. **Veröffentlichen:** Entwurf per Hand veröffentlichen („Publish release“). Erst dann ist er für Nutzer sichtbar.

## Trockenlauf und echte Veröffentlichung

Standard ist der **Trockenlauf**: Die Images werden gebaut, gescannt und als Workflow-Artefakte (`release-images`,
`release-assets`, 7 Tage) abgelegt; in die Registry wird nichts geschoben, es gibt keine Signatur und keine Attestierung.
Der Entwurf sagt das ausdrücklich. Zur echten Veröffentlichung setzt der Maintainer die Repository-Variable
`RELEASE_PUBLISH` auf `true` (Einstellungen → Secrets and variables → Actions → Variables). Dann schiebt der Job
`publish` genau die gescannten Image-Dateien (kein erneuter Bau) nach `ghcr.io/<owner>/<repo>` (Server) und
`ghcr.io/<owner>/<repo>-worker` (Worker) mit dem Tag `<Version>`, signiert beide keyless mit cosign (OIDC-Identität des
Workflows, Eintrag im öffentlichen Rekor-Log), erzeugt Herkunftsnachweise (SLSA, über `actions/attest`) und SBOM-Nachweise
und beglaubigt die Release-Dateien über `SHA256SUMS`. Es gibt bewusst keinen Tag `latest`: immer die Version oder den Digest nutzen.

Damit der Maintainer das einschalten kann, muss er einstellen (nichts davon legt der Workflow selbst an):

- Repository-Variable `RELEASE_PUBLISH=true` (nur für die Dauer eines echten Releases; sonst entfernen).
- Workflow-Berechtigungen: Einstellungen → Actions → General → Workflow permissions bleibt „Read repository contents“;
  die nötigen Rechte setzt `release.yml` je Job selbst (`packages: write`, `id-token: write`, `attestations: write` nur in
  `publish`; `contents: write` nur in `release`).
- Pakete: Das Paket `<repo>` und `<repo>-worker` in GHCR entsteht beim ersten Push; danach „Package settings“: mit dem
  Repository verknüpfen, Sichtbarkeit (öffentlich) festlegen, dem Repository Schreibrecht „Actions“ geben.
- Tag-Schutz: Rulesets → Tag-Regel für `v*`: nur Maintainer dürfen Tags anlegen, Löschen und Verschieben verbieten.
- Branch-Schutz für `main` (Pull Request, Review, Status „CI“ verpflichtend), damit nur geprüfter Code getaggt wird.
- Optional: Umgebung `release` mit Pflichtprüfer einrichten und im Workflow ergänzen, wenn ein zweites Paar Augen vor dem
  Push gewünscht ist.

Grenzen, ehrlich: **Nur `linux/amd64`.** Die Images enthalten native Module (`better-sqlite3`, `argon2`); ein arm64-Bau
unter Emulation ist weder getestet noch auf gehosteten Runnern verlässlich. Wer arm64 braucht, baut aus dem Quelltext
(`docker compose up --build`). Die Wirksamkeit von `release.yml` konnte nicht in GitHub ausgeführt werden; der erste Lauf
sollte ein Trockenlauf mit einer Vorabversion sein. Signatur und Herkunft sagen, **wer und woraus** gebaut hat, nicht, dass der Code fehlerfrei ist.

## Verifikation durch Nutzer

Nur bei einem echten Release (`RELEASE_PUBLISH=true`) vorhanden. `<digest>` steht im Release-Text.

```sh
# Herkunft (GitHub-Attestierung)
gh attestation verify oci://ghcr.io/<owner>/<repo>@sha256:<digest> --repo <owner>/<repo>

# Signatur (cosign, keyless)
cosign verify ghcr.io/<owner>/<repo>@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/<owner>/<repo>/\.github/workflows/release\.yml@refs/tags/v'

# Release-Dateien
sha256sum -c SHA256SUMS
gh attestation verify runlane-runner.mjs --repo <owner>/<repo>
```

Danach das Image **über den Digest** verwenden (`image: ghcr.io/<owner>/<repo>@sha256:<digest>`), nicht über den
beweglichen Tag. Die Befehle wurden hier nicht gegen ein echtes Release ausgeführt (es gibt noch keines); die Optionen stammen aus `gh attestation verify --help` und der cosign-Dokumentation.

## Release zurücknehmen

- **Entwurf noch nicht veröffentlicht:** Entwurf löschen, Tag löschen (`git push --delete origin v<Version>`,
  `git tag -d v<Version>`), Fehler beheben, neuen Tag auf dem korrigierten Commit setzen. Tags nie auf einen anderen Commit verschieben, auch nicht lokal behalten.
- **Bereits veröffentlicht:** Nicht überschreiben. Den Release als Vorabversion zurückstufen oder löschen und im
  Changelog der Folgeversion nennen; das Paket-Image in GHCR löschen (Package settings → Version löschen), falls es
  schädlich ist; eine Korrekturversion `v<Version+1>` veröffentlichen. Nutzer, die schon aktualisiert haben, gehen nach
  [Aktualisieren und zurückkehren](upgrade.md) zurück: Server stoppen, vorheriges Image mit der Sicherung von vor dem Update
  wiederherstellen. **Datenbankmigrationen laufen nur vorwärts**; ein älteres Image startet nicht auf einer migrierten Datenbank.
- **Sicherheitsproblem:** Details nicht in Release-Text oder Issues nennen (E-05); über die private Meldung in
  [SECURITY.md](../SECURITY.md) arbeiten, Fix als Folgeversion.

## Changelog-Format

- Eine Überschrift je Version: `## <Version>` oder `## <Version> – JJJJ-MM-TT` (Gedankenstrich oder Bindestrich), neueste
  oben. Vor dem Release darf sie nicht „in Vorbereitung“ o. ä. tragen; `pnpm release:check` lehnt das ab.
- Jede Version hat einen nicht leeren Abschnitt in Stichpunkten; die Version steht genau einmal vor.
- Je Stichpunkt: was sich für Nutzer oder Betreiber ändert, neue Umgebungsvariablen (`RUNLANE_*`, Standard, Wirkung),
  ob es eine Datenbankmigration gibt, nötige Schritte beim Update, Link in die Doku.
- Keine Ausnutzungsanleitung und keine Aufzählung ungepatchter Schwächen (E-05).
- Deutsch in `CHANGELOG.md`, Englisch in `docs/en/changelog.md`, gleiche Abschnitte.
