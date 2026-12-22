# Third-party notices

Aureon Finance (portfolio edition) is proprietary software (see [LICENSE](LICENSE)). It depends on and bundles third-party open-source components, each under its own licence. This file lists the direct dependencies, summarizes the licences of all 739 packages in `package-lock.json`, and documents the assets and UI components that need specific attribution.

The data was produced by reading the `license` field of every installed package (`package-lock.json` at the time of writing); full licence texts are in each package's folder under `node_modules` and are distributed with the installed application as required by those licences.

## Direct dependencies

| Package | Version | Licence | Kind |
|---|---|---|---|
| @dnd-kit/core | 6.3.1 | MIT | runtime |
| @napi-rs/canvas | 1.0.10 | MIT | runtime |
| @primno/dpapi | 2.0.1 | MIT | runtime |
| @tesseract.js-data/por | 1.0.0 | MIT | runtime |
| adm-zip | 0.6.0 | MIT | runtime |
| better-sqlite3 | 13.0.3 | MIT | runtime |
| exceljs | 4.4.0 | MIT | runtime |
| kysely | 0.29.5 | MIT | runtime |
| officecrypto-tool | 0.0.19 | MIT | runtime |
| pdfjs-dist | 6.3.289 | Apache-2.0 | runtime |
| react | 19.2.8 | MIT | runtime |
| react-dom | 19.2.8 | MIT | runtime |
| recharts | 2.15.4 | MIT | runtime |
| tesseract.js | 7.0.0 | Apache-2.0 | runtime |
| xlsx | 0.20.3 | Apache-2.0 | runtime |
| @playwright/test | 1.63.0 | Apache-2.0 | build/test (the UI libraries are bundled into the renderer) |
| @react-three/drei | 10.7.9 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @react-three/fiber | 9.8.2 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @testing-library/jest-dom | 7.0.1 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @testing-library/react | 16.3.3 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @testing-library/user-event | 14.6.7 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @types/adm-zip | 0.5.7 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @types/better-sqlite3 | 9.6.0 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @types/node | 24.13.3 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @types/react | 19.2.18 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @types/react-dom | 19.2.7 | MIT | build/test (the UI libraries are bundled into the renderer) |
| @vitejs/plugin-react | 5.2.0 | MIT | build/test (the UI libraries are bundled into the renderer) |
| cross-env | 10.1.0 | MIT | build/test (the UI libraries are bundled into the renderer) |
| ddd-charts | 0.1.4 | MIT | build/test (the UI libraries are bundled into the renderer) |
| electron | 44.2.0 | MIT | build/test (the UI libraries are bundled into the renderer) |
| electron-builder | 26.15.3 | MIT | build/test (the UI libraries are bundled into the renderer) |
| electron-vite | 5.0.0 | MIT | build/test (the UI libraries are bundled into the renderer) |
| esbuild | 0.28.2 | MIT | build/test (the UI libraries are bundled into the renderer) |
| jsdom | 30.0.1 | MIT | build/test (the UI libraries are bundled into the renderer) |
| motion | 14.3.0 | MIT | build/test (the UI libraries are bundled into the renderer) |
| ogl | 1.0.11 | Unlicense | build/test (the UI libraries are bundled into the renderer) |
| three | 0.186.1 | MIT | build/test (the UI libraries are bundled into the renderer) |
| typescript | 7.0.2 | Apache-2.0 | build/test (the UI libraries are bundled into the renderer) |
| vite | 7.3.6 | MIT | build/test (the UI libraries are bundled into the renderer) |
| vitest | 5.0.0 | MIT | build/test (the UI libraries are bundled into the renderer) |

## Licence summary (all 739 packages, including transitive)

| Licence | Packages |
|---|---|
| MIT | 572 |
| ISC | 64 |
| Apache-2.0 | 49 |
| BSD-3-Clause | 14 |
| BlueOak-1.0.0 | 11 |
| BSD-2-Clause | 9 |
| MIT-0 | 2 |
| Unlicense | 2 |
| SEM-CAMPO | 2 |
| MIT/X11 | 2 |
| Python-2.0 | 1 |
| CC-BY-4.0 | 1 |
| (MIT OR GPL-3.0-or-later) | 1 |
| CC0-1.0 | 1 |
| (MIT AND Zlib) | 1 |
| Zlib | 1 |
| WTFPL OR ISC | 1 |
| WTFPL | 1 |
| 0BSD | 1 |
| (MIT OR CC0-1.0) | 1 |
| (WTFPL OR MIT) | 1 |
| MIT AND ISC | 1 |

Points that deserve attention:

- **jszip** (transitive, via ExcelJS) is offered under *MIT OR GPL-3.0-or-later*; this project uses it under the **MIT** option.
- **xlsx** (SheetJS Community Edition 0.20.x, Apache-2.0) is installed from the vendor's CDN tarball because the npm registry copy is no longer updated.
- **buffers** (transitive, via ExcelJS → unzipper → binary) has no `license` field in its package.json; the upstream project is published as MIT/X11 on the npm registry.
- A few small transitive utilities are *WTFPL*, *Zlib*, *CC0-1.0*, *CC-BY-4.0* or *Python-2.0*; all are permissive.
- No package in the tree is licensed under a strong-copyleft licence without an alternative permissive option.

## UI components adapted from other projects

The visual effects of the application (animated backgrounds, glass panel, text animations, the wheel menu and the card glow) are original code written for this project, in plain CSS and React; they do not copy code from any effects library. The two components below are the only third-party UI source files, both under the plain MIT licence, which is reproduced in the linked files and in the header of each source file.

| Component(s) | Source | Licence | Where |
|---|---|---|---|
| Marquee; Bento Grid pattern (rewritten in project CSS) | Magic UI — https://magicui.design | MIT ([docs/licencas/magicui-LICENSE.md](docs/licencas/magicui-LICENSE.md)) | `app/renderer/src/animacoes/Marquee.tsx`, `app/renderer/src/painel/BentoGrid.tsx` |
| Ticker Vertical | Hyperblur — https://hyperblur.dev | MIT ([docs/licencas/hyperblur-LICENSE.md](docs/licencas/hyperblur-LICENSE.md)) | `app/renderer/src/animacoes/TickerVertical.tsx` |

## Fonts

| Font | Licence | Text |
|---|---|---|
| IBM Plex Sans (variable, from `@fontsource-variable/ibm-plex-sans` 5.3.1; font files are byte-identical to that package, internal font version 3.201) | SIL Open Font License 1.1 — copyright 2019 IBM Corp. | [docs/licencas/ibm-plex-sans-5.3.1-OFL.txt](docs/licencas/ibm-plex-sans-5.3.1-OFL.txt) (verbatim copy of the package `LICENSE`) |
| IBM Plex Mono (400 and 500, latin / latin-ext, from `@fontsource/ibm-plex-mono` 5.2.7; font files are byte-identical to that package and to 5.3.0, internal font version 2.3) | SIL Open Font License 1.1 — copyright 2017 IBM Corp. | [docs/licencas/ibm-plex-mono-5.2.7-OFL.txt](docs/licencas/ibm-plex-mono-5.2.7-OFL.txt) (verbatim copy of the package `LICENSE`) |
| Newsreader (variable, latin / latin-ext, from `@fontsource-variable/newsreader`; font files are byte-identical to versions 5.2.6 through 5.3.1, internal font version 1.003) | SIL Open Font License 1.1 — copyright 2020 The Newsreader Project Authors | [docs/licencas/newsreader-OFL.txt](docs/licencas/newsreader-OFL.txt) (OFL text with the copyright line the font itself declares; the package `LICENSE` carries the same OFL text but names only "Google Inc.") |

The font files are in `app/renderer/src/assets/fonts` (WOFF2 latin / latin-ext subsets as distributed by their packages, not modified by this project).

## Images and branding

The Aureon logo and application icon in `assets/branding` and `app/renderer/src/assets` were created for this project; all rights reserved by the repository owner. There are no stock photographs, third-party icons or sound files in the repository.

## OCR data

`@tesseract.js-data/por` (npm package: MIT; the Portuguese trained data comes from the Tesseract project, Apache-2.0) is bundled with the installer so OCR runs offline.
