# Mitentwickeln

[English](docs/en/contributing.md)

Verwende Node.js ab 22.18 und die pnpm-Version aus `package.json`. Unter Linux und WSL verwenden die Make-Ziele `flock`.

```sh
pnpm install --frozen-lockfile
make dev
```

Arbeite auf einem eigenen Branch. Beschreibe im Pull Request den Anwendungsfall, die Änderung und die durchgeführten Tests. Verwende für Screenshots ein Beispielprojekt mit erfundenen Daten. Prüfe vor dem ersten Commit deine lokale Git-Identität, wenn du deine E-Mail-Adresse privat halten möchtest.

## Prüfungen

```sh
make typecheck
make test
make lint
make build
pnpm exec playwright install chromium
make e2e
```

Die Browser-Tests verwenden eine eigene Instanz auf Port 4318 und leeren beim Start `data/e2e` und `data/e2e-projects`. Bewahre dort keine eigenen Daten auf.

Für vertrauliche Meldungen gilt [SECURITY.md](SECURITY.md).
