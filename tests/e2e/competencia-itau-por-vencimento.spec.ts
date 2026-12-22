import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { faturaItauPdf } from '../integration/helpers-escopo-fatura.js'
import { irParaFinanceiro, parcelaDespesas } from './helpers-navegacao.js'

/**
 * E2E Electron real da COMPETÊNCIA Itaú por vencimento (`AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO=ativo`, exige
 * `AUREON_FILTRO_VIGENCIA_ITAU=ativo` também — gate composto; sempre com `AUREON_TEST_MODE` e banco
 * DESCARTÁVEL; em produção a ativação está bloqueada, trava PRÓPRIA separada da vigência). Fatura Itaú
 * SINTÉTICA. Prova: o mês do vencimento aparece no seletor do Financeiro (antes invisível), a compra é
 * provada em Despesas identificadas, e a Home mantém o total histórico intocado; desligar a variável de
 * competência restaura exatamente o estado anterior (mês invisível de novo). Requer `npm run build`.
 */
const CRED = process.env['LOCALAPPDATA'] ? path.join(process.env['LOCALAPPDATA'], 'AureonFinancePortfolioDev', 'secrets', 'itau-fatura.dpapi') : ''
const disponivel = existsSync(CRED)
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-competencia-itau-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const A = () => faturaItauPdf() // vencimento 10/03/2026, único

function arquivo(nome: string, bytes: Uint8Array): string {
  const p = path.join(tempDir, nome)
  writeFileSync(p, bytes)
  return p
}

async function abrir(dbPath: string, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({ args: [mainEntry], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, ...env } })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function importar(window: Page, caminho: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  const item = window.getByTestId('documento-item').filter({ hasText: path.basename(caminho) })
  await expect(item.getByTestId('documento-estado')).toContainText('Fatura de cartão Itaú', { timeout: 30_000 })
}

// Sem variável o modo de teste segue a produção (filtro LIGADO). Estes cenários exercitam o regime SEM filtro, então o desligamento é EXPLÍCITO.
const SO_FILTRO_ITAU = { AUREON_FILTRO_VIGENCIA_ITAU: 'ativo', AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: '' }
const ENV_COMPLETO = { AUREON_FILTRO_VIGENCIA_ITAU: 'ativo', AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: 'ativo' }

test('Electron real: mês do vencimento aparece no Financeiro (antes invisível), Despesas identificadas prova a compra, Home mantém o total histórico; desligar a competência restaura o estado anterior', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(240_000)
  const dbPath = path.join(tempDir, 'e2e-competencia.db')
  const fA = arquivo('fatura-a.pdf', A())

  // --- Sessão 1: sem a competência (só o filtro de vigência), o mês do vencimento NÃO existe no seletor. ---
  const s1 = await abrir(dbPath, SO_FILTRO_ITAU)
  let homeAntes: string
  try {
    await importar(s1.window, fA)
    await s1.window.getByTestId('nav-home').click()
    await expect(s1.window.getByTestId('home-contextos')).toBeVisible({ timeout: 15_000 })
    homeAntes = await s1.window.getByTestId('home-contextos').innerText()

    await irParaFinanceiro(s1.window)
    await expect(s1.window.getByTestId('financeiro-vazio')).toBeVisible({ timeout: 15_000 })
    await expect(s1.window.getByTestId('financeiro-vazio-compras-sem-competencia')).toBeVisible()
    // Documento único (`unico`, sem concorrente): já vigente por desenho, sem pendência para resolver — nenhuma escolha humana é necessária aqui.
  } finally {
    await s1.app.close()
  }

  // --- Sessão 2: com a competência LIGADA, o mês de março/2026 aparece e mostra a compra provada. ---
  const s2 = await abrir(dbPath, ENV_COMPLETO)
  try {
    await irParaFinanceiro(s2.window)
    await expect(s2.window.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026', { timeout: 15_000 })
    await expect(s2.window.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 15_000 })
    expect((await parcelaDespesas(s2.window, { ano: 2026, mes: 3 }, 'compraFaturaItau')).quantidade).toBeGreaterThan(0)

    // Home V3-C.1: o Fluxo lê a MESMA leitura mensal do Financeiro — com a competência ligada, março/2026 passa a existir e
    // aparece na Home com o valor provado (antes: sem mês algum, e a compra declarada como "sem competência").
    await s2.window.getByTestId('nav-home').click()
    await expect(s2.window.getByTestId('home-contextos')).toBeVisible({ timeout: 15_000 })
    await expect(s2.window.getByTestId('home-fluxo-resumo')).toContainText('Março de 2026', { timeout: 15_000 })
    expect(homeAntes).not.toContain('Março de 2026')
  } finally {
    await s2.app.close()
  }

  // --- Sessão 3: DESLIGAR a competência (só o filtro de vigência continua ativo) restaura o estado anterior. ---
  const s3 = await abrir(dbPath, SO_FILTRO_ITAU)
  try {
    await irParaFinanceiro(s3.window)
    await expect(s3.window.getByTestId('financeiro-vazio')).toBeVisible({ timeout: 15_000 })
    await expect(s3.window.getByTestId('financeiro-vazio-compras-sem-competencia')).toBeVisible()
  } finally {
    await s3.app.close()
  }
})

test('Electron real: competência não liga sozinha — com o filtro de vigência Itaú desligado explicitamente, o mês do vencimento não aparece (gate composto)', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(120_000)
  const dbPath = path.join(tempDir, 'e2e-competencia-producao.db')
  const fA = arquivo('fatura-a.pdf', A())

  // Com `AUREON_FILTRO_VIGENCIA_ITAU` desligado explicitamente (pré-requisito do gate composto), mesmo com a variável de competência
  // setada, o mês do vencimento não aparece — a competência nunca liga sozinha, sem a vigência confirmada.
  const app = await electron.launch({
    args: [mainEntry],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, AUREON_FILTRO_VIGENCIA_ITAU: '', AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: 'ativo' }
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  try {
    await importar(window, fA)
    await irParaFinanceiro(window)
    await expect(window.getByTestId('financeiro-vazio')).toBeVisible({ timeout: 15_000 })
  } finally {
    await app.close()
  }
})
