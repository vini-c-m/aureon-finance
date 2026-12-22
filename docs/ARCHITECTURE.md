# Architecture

This document describes how the application is organized and the principles behind it. File names are in Portuguese because the domain vocabulary is Portuguese; a short glossary is at the end.

## 1. Layers

| Layer | Folder | Rule |
|---|---|---|
| Ingestion | `app/ingestion/<format>` | One folder per document format: a **detector** (is this file that format?), a **structure** module (what the physical layout looks like) and an **extractor**. Deterministic; no database access. |
| Domain | `app/domain` | Pure TypeScript: classification, transfers between a person's own accounts, competence (which month a fact belongs to), equivalence between sources, wealth and income semantics. No I/O. |
| Application | `app/application` | Use cases that orchestrate domain + persistence, and the **typed IPC contract** (`ipc-contract.ts`) shared by main and renderer. |
| Persistence | `app/persistence` | SQLite via better-sqlite3 and Kysely; repositories, forward-only migrations (`migrations.ts`), backups, database-path and identity guards. |
| Secrets | `app/secrets` | OS-backed secret storage, encrypted backup container, PIN, HMAC-based identifiers. |
| Shell | `app/main`, `app/preload` | Electron main process, window lifecycle, IPC handlers; `contextBridge` surface. |
| UI | `app/renderer/src` | React 19, one folder per feature (`home`, `despesas`, `patrimonio`, `pendencias`, `adicionar-documentos`, `configuracoes`, …). |

Dependencies point inward: the UI depends on the IPC contract, use cases depend on domain and persistence, the domain depends on nothing.

## 2. Three-stage data pipeline

Data moves through three physically separate stages, each with its own tables and types:

1. **Extracted record** (`RegistroExtraido`) — exactly what was observed in the document. Immutable.
2. **Proposed** (`LancamentoProposto`, `PosicaoProposta`, `ReceitaProposta`) — data being prepared, per domain (transactions, positions, income). Mutable; this is where classification and human decisions happen.
3. **Definitive** (`Transacao`, `PosicaoObservada`, `ReceitaInvestimento`) — what the dashboards read. Immutable except for narrow, audited corrections.

Promotion from stage 2 to stage 3 is explicit and only happens when the evidence is sufficient; otherwise the item stays pending and shows up in the decision center.

## 3. Idempotency and identity

Presenting the same document twice must not create money twice. Two kinds of identity are kept apart:

- **Documentary identity** — the file (hash of the exact bytes, plus the physical-document layer in `app/domain/documento-fisico.ts`).
- **Financial identity** — the fact (a purchase, a transfer, a position), compared with rules in `app/domain/equivalencia-fatos.ts` and `app/domain/correspondencia-*.ts`.

Examples handled explicitly: the same card invoice imported as a PDF and as an OCR read (equivalence is *proved* from content, the OCR copy leaves the totals, nothing is deleted); overlapping statement periods; re-importing a document whose month was already declared. Coincidences of names, ids or counts are never accepted as proof of identity.

## 4. Decisions instead of guesses

The domain never silently infers: account holder, which card or category an item belongs to, the competence month, or whether a PIX is a transfer between the person's own accounts. When evidence is insufficient the item becomes a pending decision. A decision that can be turned into a safe rule is learned and reused — within a formally validated scope, never generalized silently. Absence of information is not treated as zero.

## 5. Competence (which month does a fact belong to?)

Statements and invoices disagree on what a "month" is. The rules live in `app/domain/periodo.ts` and `app/application/competencia*.ts`: a credit-card invoice belongs to the month of its due date (when that can be proved), an account statement to the month of its dates, and a document the user must place in a month is asked once and remembered (`declarar-competencia` flow in the UI).

## 6. Process model

```
 renderer (React)  ──typed IPC──►  main  ──►  application use cases ──► persistence (SQLite)
   no Node access                                                      ▲
                                              ingestion workers  ──────┘
```

- The renderer has no Node access; it calls named channels declared in `ipc-contract.ts`.
- OCR, document decryption and the heaviest parsers run in worker threads (`app/main/*-worker.ts`), not in the main process loop.
- better-sqlite3 is synchronous; a circuit breaker (`protecao-sqlite.ts`) turns external database locks into an explicit "busy" state instead of freezing the window.

## 7. Database

SQLite with 75 forward-only migrations. On startup the schema version is verified; a database written by a newer schema is refused rather than opened. A verified backup is taken before migrating, and the migrated database is checked afterwards (integrity check, no new foreign-key violations, no table with fewer rows than in the backup); on any divergence the application stops instead of continuing silently. Database location and application identity are checked before opening (`db-path.ts`).

## 8. Glossary

| Term | Meaning |
|---|---|
| Lançamento | A transaction line |
| Fatura | Credit-card invoice |
| Extrato | Account statement |
| Posição / Ativos | A holding / the portfolio export |
| Competência | The month a fact belongs to |
| Pendência | A pending decision |
| Titular | Account holder |
| Proventos | Income from investments (dividends, interest, …) |
