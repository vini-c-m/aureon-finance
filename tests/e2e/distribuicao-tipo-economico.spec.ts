import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { irParaFinanceiro } from './helpers-navegacao.js'

/**
 * E2E Electron real (banco DESCARTÁVEL, planilha Banco A SINTÉTICA — caso de borda controlado): Despesa e Receita
 * explícitas com categoria. Antes e depois de classificar, Entradas, Saídas e Resultado (Home, Financeiro e
 * Movimentações) são IDÊNTICOS; depois, a Despesa aparece em "Despesas por categoria" (nunca em "Outras
 * movimentações") e a Receita não é despesa nem "outra movimentação". Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-distribuicao-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

function lancar(dbPath: string) {
  return electron.launch({ args: [mainEntry], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath } })
}

interface Numeros {
  financeiro: { entradas: string; saidas: string; resultado: string }
  movimentacoes: { entradas: string; saidas: string }
  home: string
}

async function lerNumeros(window: Page): Promise<Numeros> {
  await window.getByTestId('nav-home').click()
  const stats = window.getByTestId('home-fluxo-resumo')
  await expect(stats).toBeVisible({ timeout: 15_000 })
  await expect(stats).not.toContainText('Carregando') // o cartão aparece antes dos dados: lê só depois de carregado
  const home = (await stats.innerText()).replace(/\s+/g, ' ')

  await irParaFinanceiro(window)
  await expect(window.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026', { timeout: 15_000 })
  await expect(window.getByTestId('financeiro-resumo')).toBeVisible()
  const financeiro = {
    entradas: await window.getByTestId('financeiro-entradas').innerText(),
    saidas: await window.getByTestId('financeiro-saidas').innerText(),
    resultado: await window.getByTestId('financeiro-resultado').innerText()
  }

  await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
  const resumo = window.getByTestId('despesas-resumo')
  await expect(resumo).toBeVisible({ timeout: 15_000 })
  const movimentacoes = {
    entradas: (await resumo.getByTestId('despesas-kpi-entradas').locator('xpath=ancestor::span[contains(@class,"desp-resumo-linha__item")]').innerText()).replace(/\s+/g, ' '),
    saidas: (await resumo.getByTestId('despesas-kpi-saidas').locator('xpath=ancestor::span[contains(@class,"desp-resumo-linha__item")]').innerText()).replace(/\s+/g, ' ')
  }
  return { financeiro, movimentacoes, home }
}

test('Electron real: Despesa e Receita explícitas — agrupamento correto em Home, Financeiro e Movimentações, com Entradas/Saídas/Resultado idênticos', async () => {
  const arquivo = path.join(tempDir, 'banco-a-sintetico.xlsx')
  writeFileSync(
    arquivo,
    await construirBancoASintetico([
      ['02/03/2026', 'Compra Despesa', 'X', '1', '-50,00', 'Saída'],
      ['03/03/2026', 'Credito Receita', 'X', '2', '1.200,00', 'Entrada'],
      ['05/03/2026', 'Compra sem tipo', 'X', '4', '-20,00', 'Saída']
    ])
  )
  const dbPath = path.join(tempDir, 'e2e-distribuicao.db')

  // --- Sessão 1: importa e lê os números SEM classificação ---
  let antes: Numeros
  const sessao1 = await lancar(dbPath)
  try {
    const window = await sessao1.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-adicionar-documentos').click()
    const chooser = window.waitForEvent('filechooser')
    await window.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(arquivo)
    await expect(window.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 20_000 })
    antes = await lerNumeros(window)
  } finally {
    await sessao1.close()
  }
  expect(antes.financeiro.entradas).toMatch(/1\.200,00/)
  expect(antes.financeiro.saidas).toMatch(/70,00/)
  expect(antes.financeiro.resultado).toMatch(/1\.130,00/)

  // --- Classificação explícita direto no banco descartável (mesmo caminho da correção manual) ---
  const db = openDatabase(dbPath)
  try {
    const transacoes = await listarTransacoesConfirmadas(db.db)
    const por = (valor: string) => transacoes.find((t) => t.valor === valor)!
    const despesa = por('-50.00')
    await corrigirClassificacao(db.db, despesa.id, despesa.versao, {
      tipoEconomico: { acao: 'definir', valor: 'Despesa' },
      categoria: { acao: 'definir', valor: 'Alimentação' },
      subcategoria: { acao: 'definir', valor: 'Mercado' }
    })
    const receita = por('1200.00')
    await corrigirClassificacao(db.db, receita.id, receita.versao, {
      tipoEconomico: { acao: 'definir', valor: 'Receita' },
      categoria: { acao: 'definir', valor: 'Receitas' },
      subcategoria: { acao: 'definir', valor: 'Outras' }
    })
  } finally {
    await closeDatabase(db)
  }

  // --- Sessão 2: mesmos números; agrupamento conforme o contrato ---
  const sessao2 = await lancar(dbPath)
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    const depois = await lerNumeros(window)
    expect(depois).toEqual(antes) // Entradas/Saídas/Resultado (Home, Financeiro, Movimentações) permanecem iguais

    // Movimentações (tela já aberta por lerNumeros): Despesa explícita em "por categoria"; Receita nunca despesa nem "outra".
    await expect(window.getByTestId('categoria-Alimentação')).toBeVisible()
    await expect(window.getByTestId('categoria-Receitas')).toHaveCount(0)
    await expect(window.getByTestId('despesas-outras-movimentacoes')).toHaveCount(0)

    // Financeiro
    await irParaFinanceiro(window)
    await expect(window.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026', { timeout: 15_000 })
    await expect(window.getByTestId('financeiro-despesas-categoria')).toBeVisible()
    await expect(window.getByTestId('financeiro-categoria-Alimentação')).toBeVisible()
    // O NOME completo da categoria aparece, sem truncar (antes: "A"/"D" por conflito de CSS entre editorial.css e app.css).
    const nomeCategoria = window.getByTestId('financeiro-categoria-Alimentação').locator('.donut__nome')
    await expect(nomeCategoria).toHaveText('Alimentação')
    expect(await nomeCategoria.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(window.getByTestId('financeiro-categoria-Receitas')).toHaveCount(0)
    await expect(window.getByTestId('financeiro-outras-movimentacoes')).toHaveCount(0)

    // Home: a categoria da Despesa explícita agora entra na leitura de "maior categoria".
    await window.getByTestId('nav-home').click()
    // categorias/insights não aparecem mais na Home; a categoria segue verificada em Financeiro e Despesas.
  } finally {
    await sessao2.close()
  }
})
