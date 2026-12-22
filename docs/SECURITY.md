# Security and privacy notes

Aureon Finance handles financial documents, so the design assumes the data is sensitive and the machine is shared with other software.

## Threat model (what the design addresses)

| Concern | Measure |
|---|---|
| Data leaving the machine | No HTTP client or update channel in the application code; CSP `default-src 'self'`; OCR language data bundled. |
| A compromised or buggy renderer | `contextIsolation`, `sandbox`, no `nodeIntegration`; `setWindowOpenHandler` denies new windows; `will-navigate` is restricted to the app URL; a typed `contextBridge` API is the only way in. |
| Secrets in logs or UI | Document passwords and keys use the OS mechanism (DPAPI / `safeStorage`) and are not returned over IPC. Debug output is limited to non-sensitive states (*present/absent*, *decrypt succeeded/failed*). |
| Backups in the clear | Backups are a streaming AES-256-GCM container; the key comes from the password via scrypt and HKDF. Error values are codes without key, nonce, salt or content. |
| Shoulder surfing | "Hide values" masks every amount; an optional PIN protects the app and fails closed. |
| Mixing installations | The application has its own name, data folder, secret folder and installer id. `verificarIdentidadeAppAntesDeAbrir` refuses to open a database whose directory does not match the expected identity. |
| Database locked by another process | A circuit breaker converts `SQLITE_BUSY` into an explicit state instead of blocking the main process. |
| Data from a newer schema | Refused at startup; a backup is taken before any migration. |

## What the repository must never contain

Real documents, bank data, credentials, private keys, databases, backups or personal identifiers. The repository enforces this with:

- generated fictitious fixtures (`tests/unit/ingestion/*/fixtures.ts`);
- [`.gitignore`](../.gitignore) rules for databases, backups, `.env` files and local reference folders;
- `tests/unit/isolamento-portfolio.test.ts` (no database, backup or key files in the tree; no reference to another installation);
- secret scanning with Gitleaks ([`.gitleaks.toml`](../.gitleaks.toml)) and `npm run scan-secrets`.

The only findings the scanners report are synthetic placeholder credentials used by automated tests; the Gitleaks configuration allow-lists them, and only under `tests/unit` and `tests/integration`.

## Limits

- Protection of secrets relies on the Windows user profile (DPAPI); the application does not defend against an attacker who already controls the logged-in user session.
- The database file itself is not encrypted at rest; backups are.
- No third-party security audit has been performed.

## Reporting

This is a portfolio snapshot and is not maintained as a product. If you notice a security problem, please open a private contact through the repository owner's GitHub profile.
