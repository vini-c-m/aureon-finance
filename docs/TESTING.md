# Testing

This document describes how the project is tested, how to run each layer, and
the state of the last full verification, **including the failures that are
known and not yet fixed**.

## Layers

| Layer | Command | Scope |
| --- | --- | --- |
| Type check | `npm run typecheck` | Main/preload/domain (Node project) and renderer (web project) |
| Unit + renderer | `npm run test:unit` | Domain rules, parsers over synthetic fixtures, React components (Testing Library, jsdom) |
| Integration | `npm run test:integration` | Application layer against a disposable SQLite database (import pipeline, classification, idempotency, learning rules) |
| End to end | `npm run build` then `npx playwright test --config tests/e2e/playwright.config.ts` | The real Electron application driven by Playwright |
| Smoke (CI) | `tests/e2e/smoke-portfolio.spec.ts` | Launches the app in a disposable profile and fails on any page error |

All suites need `AUREON_TEST_MODE=true` (the npm scripts set it). Test mode
refuses to open any database, profile or secret store outside a temporary
directory; this is itself covered by `tests/unit/isolamento-portfolio.test.ts`
and `tests/e2e/isolamento-barreiras.spec.ts`.

Every fixture in this repository is synthetic. Tests that would need real
documents are written to skip explicitly when those documents are absent; they
never fall back to invented data silently.

## Last full verification

Run from a fresh copy of the tree: `npm ci --ignore-scripts`, Electron binary
installed with `node node_modules/electron/install.js`, then the steps below.
Node 24, Windows.

| Step | Result |
| --- | --- |
| `npm ci` | OK (about 2 min), native SQLite module loads |
| `npm run typecheck` | OK, 0 errors |
| `npm run build` | OK |
| Unit + renderer | 3,867 passed, 12 failed (see below; 3 were regressions of this repository and are fixed) |
| Integration | 1,686 passed, 2 skipped, 4 failed (all known, see below) |
| Electron launch smoke + isolation barriers | 6/6 passed |
| Full Playwright suite (231 tests) | **Interrupted** at test 178 of 231 (29 failed, 20 skipped) to avoid spending more time on known failures; the remaining 53 tests were not executed in this run, except the smoke/isolation specs, which were run on their own |

The Playwright run was stopped on purpose. Treat the end-to-end figure as a
partial result, not as a pass.

### Failures, and how they were classified

To tell new regressions from inherited ones, the failing files were re-run on a
baseline copy of the same source before any text or value was sanitized for
publication.

**Unit (12 failures)**

- 9 fail identically on the baseline, so they are **known and inherited**:
  `ReprocessamentoSenha.test.tsx` (1), `liquid-glass-cobertura.test.ts` (2),
  `cache-leituras.test.ts` (1), `comparacao-receitas-despesas-fronteira.test.ts` (2),
  `despesas-identificadas-fronteira.test.ts` (3).
- 3 were **introduced while preparing this repository** (a package description
  containing a word that a test forbids in the build config, one
  expected figure not updated after a fixture value changed, one fixture amount
  not updated in an expectation). They were fixed and re-run green.

**Integration (4 failures, all inherited)**

`fatura-santander-outro-ano`, `importacao-responsividade` (a timing threshold),
`processar-documento`, `regras-aprendidas-governanca`. All four fail identically
on the baseline.

**End to end**

Of the 20 specs that had failures in the partial run, 14 were re-run on both
copies:

- 13 fail identically on the baseline (inherited): `af-02-07` (1),
  `ai-01-02` (2), `donut-3d` (1), `f1-2-competencia-upload` (1),
  `financeiro-despesas-fatia2` (1), `importacao-responsiva-sintetica` (1),
  `liquid-glass-botoes` (1), `logo-oficial` (1), `brilho-cards` (1; formerly `magic-bento-cards`),
  `patrimonio-ux` (2), `pendencias-central` (1).
- 1 is a timing threshold (`creditos-fatura-ambiguos`, 53 ms against a 50 ms
  limit) that failed once under load and passed 3 of 3 times when run alone.

The other 8 failing specs in the partial run (`boas-vindas`, `btg-suspensao-por-conta`,
`ctrl-k`, `edicao-manual-privacidade`, `ocr-assistido`, `ocr-retomada`,
`p1-02-ocr-interrompido`, `panorama-configuravel`) were **not investigated**.
Their only differences from the source are comments and titles, and none uses a
fixture whose values were changed, but that is an inference, not a proof.

### After replacing the third-party visual effects

The animated backgrounds, glass panel, text animations, wheel menu and card glow were rewritten as original CSS/React code (see
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)). This changed no financial logic. It was validated with:

- `npm run typecheck`: clean. `npm run build`: clean. `npm run open:sandbox`: opens the app in a disposable profile.
- Renderer unit and component tests (`unit-renderer`, 189 files): 1,717 pass and 8 fail; the 8 are the same ones that fail on the baseline
  (`ReprocessamentoSenha`, `liquid-glass-cobertura`, two `*-fronteira` suites).
- A targeted Electron run (not the full suite) of the five specs that cover the changed UI, compared against the pre-sanitization baseline.
  Specs that asserted the old implementation (WebGL contexts, GSAP markup) were rewritten to assert the same behaviour on the new one; none was
  weakened to hide a failure. What still fails there fails the same way on the baseline: `qf-dock-navegacao` (three specs expect a 48 px menu
  item, the shipped wheel menu uses 56 px), `brilho-cards` (expects 15 cards on a screen that has 14) and `fundo-ripas-global`
  (a 10 px scroll-bar difference between the "with layer" and "without layer" geometry snapshots).

The full end-to-end suite was **not** re-run; its status stays "partial" as described above.

### Skips

- `capturas-portfolio.spec.ts` only runs when `AUREON_CAPTURAS_DIR` is set (it
  produces an alternative set of screenshots from in-code synthetic data).
- Specs that need a real issuer credential skip explicitly when it is absent.
- `instalador.spec.ts` needs a built installer and was not run.

## What is not covered

- The packaged installer (NSIS) was not built or exercised.
- The GitHub Actions workflow has been linted (`actionlint`) and its steps were
  reproduced locally, but it has not run on GitHub.
- Document formats other than the synthetic ones depend on real documents that
  are intentionally not part of this repository.
