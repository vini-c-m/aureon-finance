# Aureon Finance

A local-first desktop application for personal finance. It reads the documents a person already has — bank statements, credit-card invoices and brokerage position reports — organizes them into a single ledger, and shows spending, cash flow and net worth without sending anything off the machine.

<p align="center">
  <img src="docs/demo/aureon-demo.gif" alt="Aureon Finance in use: opening screen, importing synthetic documents, and the resulting overview" width="900">
</p>

*Opening screen, importing 22 synthetic documents, and the resulting overview (about 16 s, sped up while the import runs).*

<p align="center"><img src="docs/demo/visao-geral.png" alt="Overview screen" width="900"></p>
<p align="center"><em>Overview: net worth, monthly cash flow and composition.</em></p>

<p align="center"><img src="docs/demo/movimentacoes.png" alt="Transactions screen" width="900"></p>
<p align="center"><em>Transactions: the month's entries and exits, with filters.</em></p>

<p align="center"><img src="docs/demo/patrimonio.png" alt="Net worth screen" width="900"></p>
<p align="center"><em>Net worth: holders, positions by source and evolution.</em></p>

*All media come from a fully synthetic document set (fictitious holders, accounts and amounts); no real document, account or person appears.*

> **Portfolio edition.** This repository is a sanitized snapshot of a private project, published to show its engineering. It is **not** a product release: all screenshots and test data are fictitious, no real documents or credentials are included, and the application identity (app name, data folder, secret store, installer id) is separate from any other installation. See [Status and scope](#status-and-scope).

The user interface is in Brazilian Portuguese (pt-BR) and the supported document formats are Brazilian ones. Documentation is in English; source identifiers and comments mostly use Portuguese domain vocabulary.

## What it does

- **Imports real-world documents.** Account statements (PDF/XLSX), credit-card invoices (PDF, including password-protected files and scanned invoices read with OCR) and brokerage/portfolio exports (XLS/XLSX/HTML-as-XLS). Each format has its own deterministic detector and parser under [`app/ingestion`](app/ingestion).
- **Keeps human decisions explicit.** Anything ambiguous — which holder an account belongs to, how a transfer should be treated, which month a document represents — becomes a *decision* the person confirms, never a silent guess. Confirmed decisions can be reused as rules within a validated scope.
- **Never counts the same thing twice.** Document identity and financial identity are separate concepts. Re-importing a document, or importing the same invoice as a PDF and as an OCR read, does not duplicate money (see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)).
- **Shows the result.** Overview, monthly expenses (summary, transactions, calendar), net worth (positions, performance, income received), a decision center for pending items, and a privacy mode that masks every amount.
- **Runs offline.** No network calls are made by the application code; OCR language data is bundled.

## Architecture in one picture

```
 documents (PDF / XLSX / XLS)
        │
        ▼
 app/ingestion      format detectors + parsers (one folder per format)
        │  RegistroExtraido  – observed, immutable
        ▼
 app/domain         pure TypeScript rules: classification, transfers, competence,
        │           equivalence between sources, wealth and income semantics
        ▼
 app/application    use cases and the typed IPC contract (ipc-contract.ts)
        │  Proposto (LancamentoProposto / PosicaoProposta / ReceitaProposta) – editable, awaiting review
        ▼
 app/persistence    SQLite (better-sqlite3 + Kysely), 75 versioned migrations,
        │           Definitivo (Transacao / PosicaoObservada / ReceitaInvestimento)
        ▼
 app/main + app/preload + app/renderer
        Electron main process  →  contextBridge  →  React UI
```

Details, including the three-stage data pipeline and the idempotency model, are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Tech stack

| Area | Choice |
|---|---|
| Shell | Electron 44 (`contextIsolation`, `sandbox`, no `nodeIntegration`), electron-vite, electron-builder (NSIS) |
| Language | TypeScript (strict) across domain, application, persistence and UI |
| UI | React 19, Recharts, three.js / react-three-fiber for the 3D charts, Motion for animation, and original CSS/React effects |
| Data | SQLite through better-sqlite3, Kysely query builder, forward-only migrations |
| Documents | pdf.js (text extraction), ExcelJS and SheetJS (spreadsheets), officecrypto-tool (protected workbooks), Tesseract.js (OCR, Portuguese data bundled) |
| Secrets | Windows DPAPI / Electron `safeStorage`; AES-256-GCM encrypted backups (scrypt + HKDF) |
| Tests | Vitest (unit + integration), Testing Library, Playwright driving the real Electron app |

## Security and privacy

The application is designed around the assumption that the data is sensitive.

- **Local only.** The CSP is `default-src 'self'`; the code contains no HTTP client and no update channel.
- **Renderer isolation.** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, navigation and new-window requests denied; the renderer talks to the main process only through a typed `contextBridge` API.
- **Secrets never reach the UI.** Document passwords and keys are stored with the operating-system mechanism and are not returned over IPC; diagnostics are limited to states such as *present/absent* or *decrypt succeeded/failed*.
- **Encrypted backups.** A password-derived key (scrypt → HKDF) feeds a streaming AES-256-GCM container; errors carry codes, never key material.
- **Privacy controls.** "Hide values" masks amounts across the UI; an optional PIN locks the app, failing closed.
- **Isolated identity.** This edition has its own app name (`aureon-finance-portfolio`), data folder, secret folder and installer id. An identity guard refuses to open a database whose location does not match, and [`tests/unit/isolamento-portfolio.test.ts`](tests/unit/isolamento-portfolio.test.ts) fails if any code path references another installation.
- **No real data in the repository.** Fixtures are generated in code from fictitious values. Secret scanning is configured with [Gitleaks](.gitleaks.toml) and a small project script (`npm run scan-secrets`).

More in [`docs/SECURITY.md`](docs/SECURITY.md).

## Getting started

Requirements: Windows 10/11, Node.js 24, npm 11. Production features that use DPAPI are Windows-only.

```bash
npm ci --ignore-scripts          # see the note below
node node_modules/electron/install.js
npm run build                    # production bundle into dist-electron/
npm run open:sandbox             # open the app in a throw-away profile
```

> **Why `--ignore-scripts`?** `better-sqlite3` ships N-API prebuilt binaries, so no compiler is needed. Without the flag, npm falls back to `node-gyp rebuild`, which requires the Visual Studio C++ build tools. The Electron binary is then fetched explicitly by the second command.

### Running the app: throw-away profile only

`npm run dev` and `electron .` are **refused on purpose**: unpackaged code never opens a financial database. The app only runs unpackaged in *test mode*, and test mode requires the database, `userData`, `APPDATA` and `LOCALAPPDATA` to live in a disposable area.

`npm run open:sandbox` does this for you. It creates a fresh folder under the OS temp directory, points those four locations (and the `--user-data-dir` switch) at it, disables project-local references, starts the built app, and deletes the folder when you close the window (`npm run open:sandbox -- --manter` keeps it). Every launch starts empty. Nothing is read from or written to `%APPDATA%\aureon-finance-portfolio` or `%LOCALAPPDATA%\AureonFinancePortfolio`; those locations belong to a packaged install, which this repository does not distribute.

To try it, import files of the supported formats. The test suites contain generators for fictitious ones (`tests/unit/ingestion/*/fixtures.ts`).

## Testing

```bash
npm run typecheck
npm run test:unit            # unit + renderer (Vitest)
npm run test:integration     # SQLite, pipeline and use-case tests on throw-away databases
npm run build && npm run test:e2e    # Playwright against the real Electron app
```

The suite has about 580 Vitest files and 107 Playwright specs. Tests never touch a real profile: end-to-end runs use a disposable database and redirect `APPDATA`/`LOCALAPPDATA`. Current results, **including the known failures**, are documented in [`docs/TESTING.md`](docs/TESTING.md); failing tests are kept and reported, not disabled.

## Project layout

```
app/
  main/          Electron main process (windows, IPC handlers, lifecycle)
  preload/       contextBridge surface
  renderer/      React UI (feature folders: home, despesas, patrimonio, pendencias, …)
  application/   use cases + typed IPC contract
  domain/        pure business rules (no I/O)
  ingestion/     one folder per document format
  persistence/   SQLite, repositories, migrations, backups
  secrets/       OS secret storage, encrypted backup container, PIN
tests/           unit · integration · e2e · helpers · synthetic fixtures
instalador/      NSIS script (update vs. reinstall handling)
docs/            architecture, security, testing, third-party licences
```

## Status and scope

- This is a **portfolio snapshot**, taken from a working application and sanitized (identifiers, comments, fixtures). It is not maintained as an open-source project and does not accept contributions.
- Source code comments and identifiers are mostly in Portuguese, reflecting the domain vocabulary (the user interface is pt-BR too).
- Document formats are specific to a handful of Brazilian institutions; support for others would need new parsers.

## License

Copyright © 2026 vini-c-m. **All rights reserved** — see [`LICENSE`](LICENSE). Third-party components keep their own licences; see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and [`docs/licencas/`](docs/licencas). The only third-party UI source files are a marquee (Magic UI) and a vertical ticker (Hyperblur), both MIT.
