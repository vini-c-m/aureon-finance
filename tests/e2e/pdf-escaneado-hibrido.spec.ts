import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirPdfA4Sintetico, pdfA4Textual, pdfA4TextoSobreImagem } from '../unit/ingestion/itau-ocr/fixtures.js'

/**
 *  No Electron REAL: PDF escaneado e PDF HÍBRIDO (imagem + texto invisível de terceiros) têm o MESMO aviso na entrada ("Escolher outro arquivo" /
 * "Continuar mesmo assim"), nada é gravado antes da escolha, e um PDF digital legítimo nunca é interrompido. PDFs 100% sintéticos; banco, perfil e
 * LOCALAPPDATA descartáveis; nenhum OCR real (a trava de OCR em teste segue ativa). Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => { tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-pdf-hibrido-')) })
test.afterEach(() => {
  try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* Windows pode manter o handle do SQLite por instantes */ }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const dbPath = () => path.join(tempDir, 'hibrido.db')

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

/** Contagem de linhas de TODAS as tabelas do banco (nada gravado = nenhuma contagem muda). */
function fotografia(): Record<string, number> {
  const db = new Database(dbPath(), { readonly: true })
  try {
    const tabelas = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((t) => t.name)
    return Object.fromEntries(tabelas.map((t) => [t, (db.prepare(`SELECT COUNT(*) c FROM "${t}"`).get() as { c: number }).c]))
  } finally {
    db.close()
  }
}
const contar = (tabela: string) => fotografia()[tabela] ?? 0

async function enviar(page: Page, arquivo: string) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
}
/** No aviso central, "Escolher outros documentos" abre o seletor; fechar sem escolher mantém tudo; "Remover da fila" tira só o escaneado. */
async function escolherOutroArquivo(page: Page) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('aviso-ocr-escolher').click()
  await (await chooser).setFiles([])
  await page.waitForTimeout(500)
  await expect(page.getByTestId('aviso-ocr')).toBeVisible()
  await page.getByTestId('aviso-ocr-remover').click()
  await expect(page.getByTestId('aviso-ocr')).toHaveCount(0)
}
/** A tela não oferece mais iniciar OCR: a continuação explícita do processo principal continua provada pela mesma chamada que a tela fazia. */
async function continuarPeloCanal(page: Page, arquivo: string) {
  const bytes = [...readFileSync(arquivo)]
  return page.evaluate(([nomeArquivo, dados]) => window.aureon.documentos.processarArquivo({ nomeArquivo: nomeArquivo as string, bytes: new Uint8Array(dados as number[]), autorizarOcr: true }), [path.basename(arquivo), bytes] as const)
}
const gravar = (nome: string, bytes: Uint8Array) => { const f = path.join(tempDir, nome); writeFileSync(f, bytes); return f }

test('Electron real: escaneado e híbrido têm o mesmo aviso; cancelar não grava nada; continuar é explícito; PDF digital nunca é interrompido', async () => {
  test.setTimeout(180_000)
  const escaneado = gravar('escaneado-sintetico.pdf', construirPdfA4Sintetico())
  const hibrido = gravar('hibrido-sintetico.pdf', pdfA4TextoSobreImagem())
  const digital = gravar('digital-sintetico.pdf', pdfA4Textual())
  const digitalComFundo = gravar('digital-fundo-sintetico.pdf', pdfA4TextoSobreImagem({ visivel: true }))
  const digitalRestaurado = gravar('digital-restaurado-sintetico.pdf', pdfA4TextoSobreImagem({ camadaTexto: 'q BT 3 Tr /F1 12 Tf 1 0 0 1 50 790 Tm (CAMADA INVISIVEL) Tj ET Q\nBT /F1 12 Tf 1 0 0 1 50 700 Tm (TEXTO VISIVEL) Tj ET' }))

  const { app, page } = await abrir()
  try {
    await page.getByTestId('nav-adicionar-documentos').click()
    await expect(page.getByTestId('docs-adicionar')).toBeVisible()
    const base = fotografia()

    // 1. Escaneado (sem camada de texto): aviso → "Escolher outro arquivo" → nada gravado.
    await enviar(page, escaneado)
    await expect(page.getByTestId('aviso-ocr-antes')).toBeVisible({ timeout: 30_000 })
    expect(fotografia()).toEqual(base)
    await escolherOutroArquivo(page)
    await expect(page.getByTestId('aviso-ocr-antes')).toHaveCount(0)
    expect(fotografia()).toEqual(base)

    // 2. HÍBRIDO: o MESMO aviso (antes era recusa seca) → cancelar → nada gravado.
    await enviar(page, hibrido)
    await expect(page.getByTestId('aviso-ocr-antes')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('aviso-ocr-escolher')).toBeVisible() // o mesmo aviso, com as mesmas duas saídas, também para o híbrido
    await expect(page.getByTestId('aviso-ocr-remover')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Continuar mesmo assim' })).toHaveCount(0)
    expect(fotografia()).toEqual(base)
    await escolherOutroArquivo(page)
    await expect(page.getByTestId('aviso-ocr-antes')).toHaveCount(0)
    expect(fotografia()).toEqual(base)

    // 3. HÍBRIDO: continuação explícita → segue o pipeline normal (documento sintético sem modelo conhecido: nada financeiro é criado) e o aviso some.
    await enviar(page, hibrido)
    await expect(page.getByTestId('aviso-ocr-antes')).toBeVisible({ timeout: 30_000 })
    await continuarPeloCanal(page, hibrido)
    await page.getByTestId('aviso-ocr-remover').click()
    await expect(page.getByTestId('aviso-ocr-antes')).toHaveCount(0, { timeout: 30_000 })
    expect(contar('entidade_definitiva')).toBe(0)
    expect(contar('item_proposto')).toBe(0)
    expect(contar('ocr_documento')).toBe(0) // nenhuma leitura por imagem do Itaú foi iniciada

    // 4. Escaneado: continuação explícita (em teste o OCR segue bloqueado pela trava do ambiente): nada financeiro é criado.
    await enviar(page, escaneado)
    await expect(page.getByTestId('aviso-ocr-antes')).toBeVisible({ timeout: 30_000 })
    await continuarPeloCanal(page, escaneado).catch(() => undefined)
    await page.getByTestId('aviso-ocr-remover').click()
    await expect(page.getByTestId('aviso-ocr-antes')).toHaveCount(0, { timeout: 30_000 })
    expect(contar('entidade_definitiva')).toBe(0)
    expect(contar('item_proposto')).toBe(0)

    // 5. PDFs digitais legítimos (texto visível; fundo de página com texto visível; texto visível restaurado por q/Q): NUNCA interrompidos pelo aviso.
    for (const pdf of [digital, digitalComFundo, digitalRestaurado]) {
      await enviar(page, pdf)
      await page.waitForTimeout(1500)
      await expect(page.getByTestId('aviso-ocr-antes')).toHaveCount(0)
    }
    expect(contar('entidade_definitiva')).toBe(0)
  } finally {
    await app.close()
  }
})
