import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { irParaFinanceiro } from './helpers-navegacao.js'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * Paridade teste × produção no aplicativo REAL. O app abre em modo de teste (banco descartável) SEM nenhuma variável de filtro e
 * deve se comportar como a produção: Santander original + equivalente (reexportado) + divergente, com a decisão humana pelo original,
 * resulta nos totais do ORIGINAL. Em seguida, com desligamento EXPLÍCITO, o regime sem filtro soma os três extratos.
 * Fixtures 100% sintéticos (`tests/fixtures/santander-sintetico`). Requer `npm run build`.
 */
const FIX = path.resolve(process.cwd(), 'tests/fixtures/santander-sintetico')
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const VARIAVEIS_DE_FILTRO = ['AUREON_FILTRO_VIGENCIA_SANTANDER', 'AUREON_FILTRO_VIGENCIA_ITAU', 'AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO']

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-paridade-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

async function abrir(dbPath: string, override: Record<string, string> = {}): Promise<{ app: ElectronApplication; window: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !VARIAVEIS_DE_FILTRO.includes(k)) env[k] = v
  const app = await electron.launch({ args: [mainEntry], env: { ...env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, ...override } })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function importar(window: Page, arquivo: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(path.join(FIX, arquivo))
  const item = window.getByTestId('documento-item').filter({ hasText: arquivo })
  await expect(item.getByTestId('documento-estado')).toContainText(/organizado|equivalente|já/i, { timeout: 40_000 })
}

async function totais(window: Page) {
  await irParaFinanceiro(window)
  await expect(window.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 15_000 })
  return [await window.getByTestId('financeiro-entradas').innerText(), await window.getByTestId('financeiro-saidas').innerText(), await window.getByTestId('financeiro-resultado').innerText()].map((t) => t.replace(/\s+/g, ' '))
}

test('Electron real: modo de teste SEM variáveis de filtro = produção (Santander original + equivalente + divergente + decisão pelo original); desligamento explícito soma tudo', async () => {
  test.setTimeout(240_000)
  const dbPath = path.join(tempDir, 'paridade.db')

  const s1 = await abrir(dbPath)
  try {
    for (const f of ['original.pdf', 'equivalente.pdf', 'divergente.pdf']) await importar(s1.window, f)
    await abrirPendencia(s1.window, 'santander')
    const card = s1.window.locator('[data-testid^="vigencia-grupo-"]').first()
    await expect(card).toBeVisible({ timeout: 15_000 })
    await expect(card).toContainText('original.pdf')
    // Extrato 1 = original.pdf. Decisão humana explícita: vale o original.
    await s1.window.getByTestId('vigencia-opcao-2026-3-1-e1').check()
    const reconhecimento = s1.window.getByTestId('vigencia-reconhecimento-2026-3-1')
    if (await reconhecimento.count()) await reconhecimento.check()
    await s1.window.getByTestId('vigencia-confirmar-2026-3-1').click()
    await expect(s1.window.getByTestId('vigencia-decisao-2026-3-1')).toContainText('Decisão registrada: usar o Extrato 1', { timeout: 15_000 })
    // Sem variável nenhuma: igual à produção (só o original conta).
    expect(await totais(s1.window)).toEqual([expect.stringContaining('200,00'), expect.stringContaining('40,00'), expect.stringContaining('160,00')])
  } finally {
    await s1.app.close()
  }

  // Nova sessão, ainda sem variável: continua igual à produção.
  const s2 = await abrir(dbPath)
  try {
    expect(await totais(s2.window)).toEqual([expect.stringContaining('200,00'), expect.stringContaining('40,00'), expect.stringContaining('160,00')])
  } finally {
    await s2.app.close()
  }

  // Desligamento EXPLÍCITO (override de teste): regime sem filtro, soma os três extratos (200 + 200 + 275 de entradas).
  const s3 = await abrir(dbPath, { AUREON_FILTRO_VIGENCIA_SANTANDER: '' })
  try {
    expect(await totais(s3.window)).toEqual([expect.stringContaining('675,00'), expect.stringContaining('120,00'), expect.stringContaining('555,00')])
  } finally {
    await s3.app.close()
  }
})
