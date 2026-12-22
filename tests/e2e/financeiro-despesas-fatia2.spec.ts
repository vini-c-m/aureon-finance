import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { irParaFinanceiro } from './helpers-navegacao.js'

/**
 *  No Electron REAL (banco descartável, extrato SINTÉTICO): Financeiro (mês → fluxo mensal em barras → categorias)
 * e Despesas (gasto → donut interativo por categoria → movimentações). Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-fatia2-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

test('Electron real: Financeiro (fluxo mensal, categorias) e Despesas (donut interativo, filtro, privacidade)', async () => {
  test.setTimeout(120_000)
  const conta = path.join(tempDir, 'conta.xlsx')
  const linhas = (mes: string) => [
    [`02/${mes}/2026`, 'Restaurante sintético', 'Restaurante Exemplo', '1', '-185,50', 'Saída'],
    [`08/${mes}/2026`, 'Assinatura streaming', 'Streaming Exemplo', '2', '-39,90', 'Saída'],
    [`10/${mes}/2026`, 'Transferência recebida', 'Origem Exemplo', '3', '8.200,00', 'Entrada']
  ]
  writeFileSync(conta, await construirBancoASintetico([...linhas('03'), ...linhas('04')]))

  const app = await electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(tempDir, 'fatia2.db') } })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(conta)
    await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText(/organizado|Extrato/i, { timeout: 30_000 })

    // ---------- Financeiro ----------
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 15_000 })
    // um único módulo de contexto: mês, entradas, saídas e variação
    const modulo = page.getByTestId('financeiro-modulo-mes')
    for (const id of ['financeiro-entradas', 'financeiro-saidas', 'financeiro-resultado']) await expect(modulo.getByTestId(id)).toBeVisible()
    await expect(page.getByTestId('financeiro-mes-atual')).toBeVisible() // o mês único mora na barra de abas
    // fluxo mensal = barras agrupadas (2 meses × 2 barras) e não uma tabela
    const serie = page.getByTestId('financeiro-serie-mensal')
    // 3D (WebGL, 1.5H): uma cena com as barras e SEM barras 2D cheias; 2D (fallback): 2 meses × 2 barras — mesmo conteúdo, duas representações
    if ((await serie.locator('.gf__ch').getAttribute('data-modo')) === '3d') { await expect(serie.locator('canvas')).toHaveCount(1); await expect(serie.locator('.gf__barra')).toHaveCount(0) }
    else await expect(serie.locator('.gf__barra')).toHaveCount(4)
    await expect(page.getByTestId('financeiro-serie-tabela')).not.toHaveAttribute('open', '')
    // clicar num mês do gráfico muda o mês analisado
    await serie.getByRole('button', { name: /^Março de 2026/ }).click()
    await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026')
    // categorias: nome completo, percentual e valor (donut compartilhado)
    const alimentacao = page.getByTestId('financeiro-categoria-Alimentação')
    await expect(alimentacao).toBeVisible()
    await expect(alimentacao.locator('.donut__nome')).toHaveText('Alimentação')
    await expect(alimentacao.locator('.donut__pct')).toHaveText(/\d+,\d%/)
    await alimentacao.hover()
    await expect(page.getByTestId('financeiro-categorias-centro')).toContainText('Alimentação')
    // não há mais o módulo de insights redundante; o cadastro manual segue presente
    await expect(page.getByTestId('financeiro-insights')).toHaveCount(0)
    await expect(page.getByTestId('receitas-manuais')).toBeVisible()

    // ---------- Despesas ----------
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await expect(page.getByTestId('despesas-resumo')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('despesas-kpi-saidas')).toContainText('R$')
    // Movimentações usa a barra de categorias compacta (a pizza fica no Resumo do mês)
    const donut = page.getByTestId('despesas-distribuicao-categorias')
    await expect(donut.locator('.catbar__seg').first()).toBeVisible()
    await expect(page.getByTestId('categoria-Receitas')).toHaveCount(0)
    const nomeDespesa = page.getByTestId('categoria-Alimentação')
    await expect(nomeDespesa).toContainText('Alimentação')
    await expect(nomeDespesa).toContainText('R$')
    await expect(page.getByTestId('despesas-categorias-centro')).toContainText('R$')
    // clique fixa a seleção E filtra a lista
    await nomeDespesa.click()
    await expect(nomeDespesa).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('despesas-universo')).toContainText('Alimentação')
    await expect(page.getByTestId('movimentacoes-lista')).toContainText('Restaurante sintético')
    await expect(page.getByTestId('movimentacoes-lista')).not.toContainText('Assinatura streaming')
    // teclado: foco na outra categoria destaca; Enter troca o filtro
    await page.getByTestId('categoria-Despesas Diversas').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('despesas-universo')).toContainText('Despesas Diversas')
    await page.getByRole('button', { name: 'Limpar filtros' }).click()

    // ---------- privacidade global: nenhum valor no donut/centro/aria/title ----------
    await page.getByTestId('botao-ocultar-valores').click()
    const htmlDonut = await donut.innerHTML()
    expect(htmlDonut).not.toMatch(/R\$\s?-?\d/)
    expect(htmlDonut).not.toMatch(/\d{1,3}(\.\d{3})*,\d{2}/)
    await expect(nomeDespesa).toContainText('Alimentação')
    await expect(page.getByTestId('despesas-kpi-saidas')).toHaveText('••••••')
    await page.getByTestId('botao-ocultar-valores').click()
  } finally {
    await app.close()
  }
})
