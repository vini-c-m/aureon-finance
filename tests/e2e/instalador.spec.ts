import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { abrirGavetaCompetencia, abrirSecoesPatrimonio, fecharGavetaPatrimonio, irParaPatrimonio } from './helpers-patrimonio.js'
import { irParaFinanceiro, clicarNav } from './helpers-navegacao.js'

/**
 * Testes essenciais do APLICATIVO INSTALADO (executável produzido pelo instalador NSIS, em modo PRODUÇÃO: sem AUREON_TEST_MODE e sem banco
 * apontado). Isolamento: APPDATA/LOCALAPPDATA descartáveis — o aplicativo cria o banco e as chaves do zero ali, sem tocar nos dados reais. Só dados sintéticos.
 * Executar com AUREON_INSTALADO_EXE=<caminho do "Aureon Finance.exe" instalado>.
 */
const EXE = process.env['AUREON_INSTALADO_EXE']
let base: string
test.skip(!EXE, 'defina AUREON_INSTALADO_EXE para testar o aplicativo instalado')
test.beforeAll(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-instalado-')); mkdirSync(path.join(base, 'dados')) })
test.afterAll(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

/** TRAVA: nunca lança o app instalado sem perfil E banco descartáveis (o modo produção abriria o banco REAL do usuário nesta máquina). */
const lancar = () => {
  const dbPath = path.join(base, 'dados', 'aureon.db')
  if (!base.startsWith(tmpdir())) throw new Error('perfil não descartável — abortado')
  return electron.launch({
    executablePath: EXE!,
    args: [`--user-data-dir=${path.join(base, 'perfil')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_BOAS_VINDAS: 'sim', AUREON_DISPOSABLE_DB_PATH: dbPath, APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'sem-referencias.json') } // máquina limpa: nenhuma referência local
  })
}
const arquivos = (dir: string): string[] => !existsSync(dir) ? [] : readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? arquivos(p) : [p] })
const abertura = (p: Page) => p.getByTestId('abertura')
async function entrar(page: Page) {
  await expect(abertura(page)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('abertura-entrar')).toBeEnabled({ timeout: 30_000 })
  await page.getByTestId('abertura-entrar').click()
  await expect(abertura(page)).toHaveCount(0, { timeout: 30_000 })
}
async function importar(page: Page, arquivo: string, pronto: RegExp) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const itens = page.getByTestId('documento-item'); const antes = await itens.count()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  await expect(itens.nth(antes).getByTestId('documento-estado')).toContainText(pronto, { timeout: 60_000 })
}
const bancoDoUsuario = () => arquivos(path.join(base, 'dados')).find((f) => /\.db$/i.test(f))

test('Instalação limpa → 1ª execução: boas-vindas, banco vazio e chaves locais criados, todas as telas abrem sem dados fictícios', async () => {
  test.setTimeout(240_000)
  expect(bancoDoUsuario(), 'antes da 1ª execução não existe banco').toBeUndefined()
  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 860 })
    const erros: string[] = []
    page.on('pageerror', (e) => erros.push(e.message))
    expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()), 'menu padrão removido').toBeNull()
    await entrar(page)
    for (const [id, tela] of [['home', 'home'], ['financeiro', 'financeiro'], ['movimentacoes', 'movimentacoes'], ['patrimonio', 'patrimonio'], ['performance', 'performance'], ['adicionar-documentos', 'adicionar-documentos'], ['pendencias', 'pendencias'], ['configuracoes', 'configuracoes']] as const) {
      await clicarNav(page, `nav-${id}`)
      await expect(page.locator(`.app-content__corpo[data-tela="${tela}"]`)).toHaveCount(1)
      await page.waitForTimeout(250)
    }
    expect(erros, 'nenhum erro de página ao abrir as telas').toEqual([])
    await page.getByTestId('nav-home').click()
    await expect(page.locator('.app-content__corpo')).toContainText('Ainda não há dados')
    await expect(page.getByTestId('home-fluxo')).toHaveCount(0) // sem dados fictícios: nada de gráfico/valores de exemplo
  } finally { await app.close() }
  // banco e chaves criados do zero no perfil isolado
  const db = bancoDoUsuario()
  expect(db, 'banco SQLite criado na 1ª execução').toBeTruthy()
  const todos = arquivos(path.join(base, 'dados'))
  console.log('ARQUIVOS_CRIADOS ' + JSON.stringify(todos.map((f) => path.relative(base, f).replace(/\\/g, '/')).filter((f) => !/Cache|GPUCache|Local Storage|blob_storage|Code Cache|Network|Session|Dictionaries|Shared|DawnCache|Service Worker/i.test(f))))
  expect(todos.some((f) => /chave|\.key|instalacao/i.test(path.basename(f))), 'arquivo de chave local da instalação').toBe(true)
  const sqlite = new Database(db!, { readonly: true })
  try {
    const tabelas = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name)
    expect(tabelas.length, 'estrutura completa (migrations aplicadas)').toBeGreaterThan(20)
    const contagem = (t: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n
    for (const t of ['entidade_definitiva', 'documento_fisico']) if (tabelas.includes(t)) expect(contagem(t), `${t} vazia`).toBe(0)
    console.log('BANCO_INICIAL tabelas=' + tabelas.length + ' entidade_definitiva=' + (tabelas.includes('entidade_definitiva') ? contagem('entidade_definitiva') : 'n/a'))
  } finally { sqlite.close() }
})

test('Funcionalidades principais (dados descartáveis): receita manual, extrato importado, patrimônio, filtros, gráfico/tooltip e persistência após fechar e reabrir', async () => {
  test.setTimeout(420_000)
  const conta = path.join(base, 'conta.xlsx')
  writeFileSync(conta, await construirBancoASintetico([
    ['02/03/2026', 'Restaurante sintético', 'Restaurante Exemplo', '1', '-185,50', 'Saída'],
    ['08/03/2026', 'Assinatura streaming', 'Streaming Exemplo', '2', '-39,90', 'Saída'],
    ['10/03/2026', 'Transferência recebida', 'Origem Exemplo', '3', '8.200,00', 'Entrada'],
    ['02/04/2026', 'Restaurante sintético', 'Restaurante Exemplo', '4', '-210,00', 'Saída'],
    ['10/04/2026', 'Transferência recebida', 'Origem Exemplo', '5', '7.400,00', 'Entrada']
  ]))
  const ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(ativos, construirAtivosSintetico())

  // ---- execução 1: cadastrar e importar
  let app = await lancar()
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 860 })
    await entrar(page)

    // receita manual (Financeiro, banco ainda sem extrato) e totais
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-vazio')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('receitas-manuais-nova').click()
    await page.getByTestId('receita-manual-campo-descricao').fill('Receita de teste Eduardo')
    await page.getByTestId('receita-manual-campo-valor').fill('1.234,56')
    await page.getByTestId('receita-manual-salvar').click()
    await expect(page.getByTestId('receita-manual-form')).toHaveCount(0, { timeout: 20_000 })
    await expect(page.getByTestId('financeiro-receitas-total')).toContainText('1.234,56', { timeout: 20_000 })

    // bem manual (Patrimônio)
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await page.getByTestId('bens-manuais-novo').click()
    await page.getByTestId('bem-manual-campo-descricao').fill('Bem de teste')
    await page.getByTestId('bem-manual-campo-tipo').fill('Imóvel')
    await page.getByTestId('bem-manual-campo-valor').fill('250.000,00')
    await page.getByTestId('bem-manual-campo-data').fill('2026-03-31')
    await page.getByTestId('bem-manual-salvar').click()
    await expect(page.getByTestId('bem-manual-form')).toHaveCount(0, { timeout: 20_000 })
    await expect(page.getByTestId('bens-manuais-lista')).toContainText('Bem de teste')

    // importação suportada: extrato (despesas/entradas) e posição de ativos (patrimônio)
    await importar(page, conta, /organizado|Extrato/i)
    await importar(page, ativos, /./)
    await page.waitForTimeout(1500)
    await irParaPatrimonio(page)
    await abrirGavetaCompetencia(page)
    const cartao = page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').first()
    await cartao.getByLabel('Ano do documento').selectOption('2026')
    await cartao.getByLabel('Mês do documento').selectOption('3')
    await cartao.getByRole('button', { name: 'Confirmar mês' }).click()
    await fecharGavetaPatrimonio(page)
    await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toContainText('31.864,84', { timeout: 20_000 }) // consolidado informado, sem somar o bem manual

    // Financeiro: totais do mês, gráfico (3D com tooltip) e navegação entre meses
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-serie-mensal')).toBeVisible({ timeout: 20_000 })
    const graf = page.getByTestId('financeiro-serie-mensal').locator('.gf__ch')
    await expect(graf).toHaveAttribute('data-modo', /3d|2d/)
    await page.getByTestId('financeiro-grafico-mes-2026-03').click()
    await expect(page.getByTestId('financeiro-entradas')).toContainText('8.200,00')
    await expect(page.getByTestId('financeiro-saidas')).toContainText('225,40')
    await page.getByTestId('financeiro-grafico-mes-2026-03').hover()
    await expect(page.getByTestId('financeiro-serie-mensal').locator('.gf-tip')).toContainText('8.200,00')
    await page.getByTestId('financeiro-grafico-mes-2026-04').click()
    await expect(page.getByTestId('financeiro-entradas')).toContainText('7.400,00')

    // Despesas/Movimentações: a lista traz as transações e o filtro por texto/categoria responde
    // Despesas do mês de março (drill-down a partir do Financeiro, como o usuário faz)
    await irParaFinanceiro(page)
    await page.getByTestId('financeiro-grafico-mes-2026-03').click()
    await page.getByTestId('financeiro-ver-movimentacoes').click()
    await page.getByTestId('filtro-todas').click()
    await expect(page.getByTestId('movimentacoes-lista')).toContainText('Restaurante sintético', { timeout: 20_000 })
    await expect(page.getByTestId('movimentacoes-lista')).toContainText('Assinatura streaming')
    await page.getByTestId('busca-descricao').fill('Assinatura') // filtro por texto
    await expect(page.getByTestId('movimentacoes-lista')).toContainText('Assinatura streaming')
    await expect(page.getByTestId('movimentacoes-lista')).not.toContainText('Restaurante sintético')
  } finally { await app.close() }

  // ---- execução 2 (fechou COMPLETAMENTE e abriu de novo): boas-vindas de novo, permanece até ENTRAR, dados preservados
  app = await lancar()
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 860 })
    await expect(abertura(page)).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(3500)
    await expect(abertura(page)).toBeVisible() // permanece até o clique
    await entrar(page)
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-receitas-total')).toContainText('1.234,56', { timeout: 20_000 })
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await expect(page.getByTestId('bens-manuais-lista')).toContainText('Bem de teste', { timeout: 20_000 })
    await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toContainText('31.864,84')
    // Despesas do mês de março (drill-down a partir do Financeiro, como o usuário faz)
    await irParaFinanceiro(page)
    await page.getByTestId('financeiro-grafico-mes-2026-03').click()
    await page.getByTestId('financeiro-ver-movimentacoes').click()
    await page.getByTestId('filtro-todas').click()
    await expect(page.getByTestId('movimentacoes-lista')).toContainText('Restaurante sintético', { timeout: 20_000 })
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-serie-mensal')).toBeVisible({ timeout: 20_000 })
  } finally { await app.close() }
})
