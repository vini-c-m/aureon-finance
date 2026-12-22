import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { ARIAL_DISPONIVEL, construirFaturaItauRasterSintetica } from '../unit/ingestion/itau-ocr/pdf-raster-sintetico.js'
import { irParaFinanceiro } from './helpers-navegacao.js'
import { abrirPendencia, fecharDetalhePendencia } from './helpers-pendencias.js'

/**
 * Revisão OCR pendente sobrevive ao reinício do Electron: continua sinalizada (Home, selo da sidebar, Pendências — nunca
 * "Tudo certo"), acessível ("Retomar revisão"), sem duplicar nem reprocessar o documento, e some quando todas as linhas são decididas.
 * Ao retomar valem a privacidade e os recortes; depois de confirmar, val (compra é Saída e entra nos
 * totais com o filtro Itaú ligado). PDF raster 100% sintético; banco, perfil e LOCALAPPDATA descartáveis. Requer `npm run build`.
 */
test.skip(!ARIAL_DISPONIVEL, 'fonte Arial do sistema indisponível — a fixture raster sintética não pode ser gerada (skip explícito)')

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-ocr-retomada-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const dbPath = () => path.join(tempDir, 'ocr.db')

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

function contar(tabela: string, onde = '1=1'): number {
  const db = new Database(dbPath(), { readonly: true })
  try {
    return (db.prepare(`SELECT COUNT(*) c FROM ${tabela} WHERE ${onde}`).get() as { c: number }).c
  } finally {
    db.close()
  }
}

async function preencherEConfirmar(linha: ReturnType<Page['locator']>, ordem: number, valor: string) {
  await linha.getByLabel('Data').fill(`0${ordem}/03`)
  await linha.getByLabel('Descrição').fill(`ITEM ${ordem}`)
  await linha.getByLabel('Valor').fill(valor)
  await linha.getByLabel('Sinal').selectOption('positivo')
  await linha.getByRole('button', { name: 'Confirmar linha' }).click()
}

test('Electron real: revisão OCR pendente → reinício → continua sinalizada e acessível → retomar → resolver tudo → pendência some', async () => {
  test.setTimeout(420_000)
  const pdf = path.join(tempDir, 'fatura-raster-sintetica.pdf')
  writeFileSync(pdf, construirFaturaItauRasterSintetica())

  let { app, page } = await abrir()
  try {
    // 1. Importa o raster: a revisão OCR fica pendente (5 linhas, nenhuma decidida) e JÁ aparece como ação pendente.
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(pdf)
    await page.getByTestId('aviso-ocr-continuar').click() // aviso obrigatório antes do OCR
    await expect(page.getByTestId('ocr-revisao')).toBeVisible({ timeout: 300_000 })
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-decisao-ocr')).toContainText('1 fatura tem linha que o Aureon não conseguiu ler com segurança')
    await expect(page.getByTestId('home-sem-pendencias')).toHaveCount(0)
    await expect(page.getByTestId('nav-pendencias')).toContainText('1')
    await app.close()

    // 2. Reinício completo com o MESMO banco: a revisão persistida continua sinalizada — Home, selo e Pendências, nunca "Tudo certo".
    ;({ app, page } = await abrir())
    await expect(page.getByTestId('home-decisao-ocr')).toContainText('1 fatura tem linha que o Aureon não conseguiu ler com segurança', { timeout: 30_000 })
    await expect(page.getByTestId('home-sem-pendencias')).toHaveCount(0)
    await expect(page.getByTestId('nav-pendencias')).toContainText('1')
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pendencias-cabecalho')).toContainText('1 decisão precisa de você')
    await expect(page.getByTestId('pendencias-vazio')).toHaveCount(0)
    await abrirPendencia(page, 'ocr', { navegar: false })
    await expect(page.getByTestId('pc-cartao-ocr')).toContainText('1 fatura tem linha que o Aureon não conseguiu ler com segurança')
    await expect(page.locator('[data-testid^="pendencia-ocr-resumo-"]')).toContainText('5 linhas aguardam sua decisão')

    // 3. Retomar: a MESMA revisão (sem reprocessar): recortes carregam e a privacidade vale.
    await page.locator('[data-testid^="pendencia-ocr-retomar-"]').click()
    const recortes = page.locator('img.ocr-linha__recorte')
    await expect(recortes).toHaveCount(5)
    await expect.poll(() => recortes.evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))).toBe(true)
    const valores = (await page.locator('[data-testid^="ocr-linha-"] label:has-text("Valor") input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).filter((v) => /\d/.test(v))
    expect(valores.length).toBeGreaterThan(0)
    await page.getByTestId('botao-ocultar-valores').dispatchEvent('click') // a gaveta cobre o cabeçalho: dispara o clique no controle global
    await expect(page.locator('img.ocr-linha__recorte')).toHaveCount(0)
    const dom = await page.evaluate(() => [document.body.innerHTML, ...[...document.querySelectorAll('input, textarea, select')].map((e) => (e as HTMLInputElement).value)].join('|'))
    for (const v of valores) expect(dom, 'valor vazou no DOM oculto').not.toContain(v)
    await page.getByTestId('botao-ocultar-valores').dispatchEvent('click') // a gaveta cobre o cabeçalho: dispara o clique no controle global
    await expect(page.locator('img.ocr-linha__recorte')).toHaveCount(5)

    // 4. Resolve tudo: 3 compras confirmadas (100, 200, 300) e 2 linhas rejeitadas. Cada decisão relê a contagem.
    const linhas = page.locator('[data-testid^="ocr-linha-"]')
    await preencherEConfirmar(linhas.nth(0), 1, '100,00')
    await expect(page.locator('[data-testid^="pendencia-ocr-resumo-"]')).toContainText('4 linhas aguardam sua decisão')
    await preencherEConfirmar(linhas.nth(1), 2, '200,00')
    await preencherEConfirmar(linhas.nth(2), 3, '300,00')
    await expect(page.locator('[data-testid^="pendencia-ocr-resumo-"]')).toContainText('2 linhas aguardam sua decisão')
    await linhas.nth(3).getByRole('button', { name: 'Rejeitar linha' }).click()
    await linhas.nth(4).getByRole('button', { name: 'Rejeitar linha' }).click()

    // 5. Tudo decidido: a pendência desaparece (Pendências, Home e selo) — e só então "Tudo certo".
    await fecharDetalhePendencia(page)
    await page.getByTestId('pc-aba-visao-geral').click()
    await expect(page.getByTestId('pendencias-vazio')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('pendencias-ocr')).toHaveCount(0)
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-sem-pendencias')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('home-decisao-ocr')).toHaveCount(0)

    // Não duplicou nem reprocessou: um documento, uma revisão, cinco linhas; três fatos (e nada por rejeição).
    expect(contar('documento_fisico')).toBe(1)
    expect(contar('ocr_documento')).toBe(1)
    expect(contar('ocr_linha', "secao = 'lancamentos-atuais'")).toBe(5)
    expect(contar('entidade_definitiva')).toBe(3)

    // 6.: depois de confirmar a revisão retomada, as compras são SAÍDAS e entram nos totais (filtro Itaú ligado).
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('financeiro-saidas')).toContainText('600,00')
    await expect(page.getByTestId('financeiro-entradas')).toContainText('0,00')
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await expect(page.locator('.movimentacoes__linha', { hasText: 'ITEM 2' })).toContainText('Saída não classificada')

    // 7. Reinício depois de resolver: continua resolvido (nenhuma pendência fantasma).
    await app.close()
    ;({ app, page } = await abrir())
    await expect(page.getByTestId('home-sem-pendencias')).toBeVisible({ timeout: 30_000 })
  } finally {
    await app.close()
  }
})
