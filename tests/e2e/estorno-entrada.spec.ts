import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { faturaC6Cifrada, instalarCredenciaisSinteticas } from '../integration/helpers-escopo-fatura.js'
import { LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { irParaFinanceiro, irParaMovimentacoes } from './helpers-navegacao.js'

/**
 * E2E Electron real (perfil DESCARTÁVEL, faturas e credencial SINTÉTICAS): compra é Saída, estorno é Entrada, no mês da fatura, sem procurar a compra.
 * Cobre parcial no mesmo mês, integral em mês diferente, estorno sem compra, classificação manual pela tela, reapresentação e a mesma leitura em todas as telas.
 * Requer `npm run build`.
 */
let dir: string
let senhaC6: string
let localAnterior: string | undefined

test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-estorno-'))
  localAnterior = process.env['LOCALAPPDATA']
  senhaC6 = instalarCredenciaisSinteticas(dir).senhaC6
})
test.afterEach(() => {
  process.env['LOCALAPPDATA'] = localAnterior
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'user-data')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'e2e.db'), AUREON_SEM_DIALOGO_DE_RECUSA: 'true', AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'sem-referencias.json') } as Record<string, string>
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1366, height: 900 })
  return { app, page }
}

async function importar(page: Page, nome: string, bytes: Uint8Array) {
  const caminho = path.join(dir, nome)
  writeFileSync(caminho, bytes)
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  await expect(page.getByTestId('documento-item').filter({ hasText: nome }).getByTestId('documento-estado')).toContainText(/Documento|Fatura/, { timeout: 40_000 })
  await expect(page.getByRole('button', { name: 'Selecionar documentos' })).toBeEnabled({ timeout: 40_000 })
}

const api = <T,>(page: Page, expressao: string) => page.evaluate(expressao) as Promise<T>
const foto = (page: Page, nome: string) => (process.env['AUREON_FOTOS'] ? page.screenshot({ path: path.join(process.env['AUREON_FOTOS'], `${nome}.png`) }) : Promise.resolve())

/** O mês é compartilhado entre Resumo do mês e Movimentações: avança pela seta, como a pessoa faz. */
async function irParaAbril(page: Page) {
  const atual = page.getByTestId('financeiro-mes-atual')
  await expect(atual).toBeVisible({ timeout: 20_000 })
  for (let i = 0; i < 4 && (await atual.innerText()) !== 'Abril de 2026'; i++) await page.getByTestId('financeiro-mes-seguinte').click()
  await expect(atual).toHaveText('Abril de 2026')
}

type Mes = { fluxo: { entradasValor: string; saidasValor: string; resultadoValor: string; ambiguosValor: string; estornos: { quantidade: number; valor: string } } }
type Mov = { id: number; descricao: string; valor: string; tipoEconomico: string | null; categoria: string | null; fluxoFinanceiro: { tipo: string; estorno?: true } }
const mes = (page: Page, m: number) => api<Mes>(page, `window.aureon.financeiro.resumoMensal({ano:2026,mes:${m}})`).then((r) => r.fluxo)
const movs = (page: Page, m: number) => api<Mov[]>(page, `window.aureon.movimentacoes.listar({ano:2026,mes:${m}})`)

test('Compra é Saída e estorno é Entrada, em Home, Despesas, Movimentações, fluxo e Resultado', async () => {
  test.setTimeout(180_000)
  const { app, page } = await abrir()
  try {
    const fatura = (nomeAba: string, linhas: Array<[string, string, number]>) =>
      faturaC6Cifrada(senhaC6, linhas.map(([dataCompra, descricao, valorReais]) => ({ ...LINHA_UNICA, dataCompra, descricao, valorReais })), { nomeAba })
    const fevereiro = await fatura('10 de Fevereiro', [['09/02/2026', 'LOJA ALFA', 100], ['09/02/2026', 'LOJA BETA', 80], ['09/02/2026', 'Estorno LOJA BETA', -30]])
    // abril: integral de uma compra de fevereiro, um estorno sem compra alguma e um crédito que o documento não identifica
    const abril = await fatura('10 de Abril', [['09/04/2026', 'LOJA GAMA', 50], ['09/04/2026', 'Estorno LOJA ALFA', -100], ['09/04/2026', 'Estorno LOJA SEM COMPRA', -12.5], ['09/04/2026', 'CREDITO DELTA', -25]])
    await importar(page, 'c6-fevereiro.xlsx', fevereiro)
    await importar(page, 'c6-abril.xlsx', abril)

    expect(await mes(page, 2)).toMatchObject({ saidasValor: '180.00', entradasValor: '30.00', resultadoValor: '-150.00', estornos: { quantidade: 1, valor: '30.00' } })
    // fevereiro não é mexido pelo estorno de abril
    expect(await mes(page, 4)).toMatchObject({ saidasValor: '50.00', entradasValor: '112.50', resultadoValor: '62.50', ambiguosValor: '25.00', estornos: { quantidade: 2, valor: '112.50' } })

    // classificação MANUAL pela tela: o crédito não identificado vira estorno
    await irParaMovimentacoes(page)
    await irParaAbril(page)
    const credito = (await movs(page, 4)).find((m) => m.descricao === 'CREDITO DELTA')!
    expect(credito.fluxoFinanceiro.tipo).toBe('ambiguo')
    const linha = page.getByTestId(`movimentacao-${credito.id}`)
    await page.getByPlaceholder(/Buscar/i).first().fill('CREDITO DELTA')
    await linha.getByTestId(`classificacao-editar-${credito.id}`).click({ timeout: 20_000 })
    const campo = `classificacao-campo-${credito.id}-tipoEconomico`
    if (await page.getByTestId(`${campo}-acao`).count()) await page.getByTestId(`${campo}-acao`).selectOption('definir')
    await page.getByTestId(`${campo}-valor`).selectOption('Estorno')
    await page.getByTestId(`classificacao-salvar-${credito.id}`).click()
    await expect.poll(async () => (await mes(page, 4)).entradasValor).toBe('137.50')
    expect(await mes(page, 4)).toMatchObject({ saidasValor: '50.00', resultadoValor: '87.50', ambiguosValor: '0.00', estornos: { quantidade: 3, valor: '137.50' } })
    expect(await mes(page, 2)).toMatchObject({ saidasValor: '180.00', entradasValor: '30.00' })

    // reapresentar os mesmos documentos não duplica
    await importar(page, 'c6-fevereiro-de-novo.xlsx', fevereiro)
    await importar(page, 'c6-abril-de-novo.xlsx', abril)
    expect((await movs(page, 2)).length + (await movs(page, 4)).length).toBe(7)
    expect((await mes(page, 4)).entradasValor).toBe('137.50')

    // a mesma leitura em todas as superfícies
    for (const m of [2, 4]) {
      const f = await mes(page, m)
      const lista = await movs(page, m)
      const soma = (t: string) => lista.filter((x) => x.fluxoFinanceiro.tipo === t).reduce((s, x) => s + Math.abs(Math.round(Number(x.valor) * 100)), 0)
      const sankey = await api<{ entradasCentavos: number; saidasCentavos: number; resultadoCentavos: number; fechaEmCentavos: boolean; origens: Array<{ id: string; centavos: number }> }>(page, `window.aureon.financeiro.fluxoDoDinheiro({ano:2026,mes:${m}})`)
      const cent = (v: string) => Math.round(Number(v) * 100)
      expect([soma('entrada'), soma('saida')]).toEqual([cent(f.entradasValor), cent(f.saidasValor)])
      expect(sankey).toMatchObject({ entradasCentavos: cent(f.entradasValor), saidasCentavos: cent(f.saidasValor), resultadoCentavos: cent(f.resultadoValor), fechaEmCentavos: true })
      expect(sankey.origens).toEqual([expect.objectContaining({ id: 'estornos', centavos: cent(f.estornos.valor) })])
    }
    const home = await api<{ entradasValor: string; saidasValor: string; salarioIdentificado: { quantidade: number } }>(page, 'window.aureon.home.resumo()')
    expect(home).toMatchObject({ entradasValor: '167.50', saidasValor: '230.00', salarioIdentificado: { quantidade: 0 } })

    // telas
    await irParaMovimentacoes(page)
    await irParaAbril(page)
    await expect(page.getByTestId(`movimentacao-${credito.id}-tipo-economico`)).toHaveText('Estorno')
    await expect(page.getByTestId('despesas-kpi-estornos')).toContainText('137,50')
    await foto(page, 'movimentacoes-estornos')
    await irParaFinanceiro(page)
    await irParaAbril(page)
    await expect(page.getByTestId('financeiro-entradas')).toContainText('137,50')
    await expect(page.getByTestId('financeiro-saidas')).toContainText('50,00')
    await expect(page.getByTestId('financeiro-resultado')).toContainText('87,50')
    await expect(page.getByTestId('financeiro-entradas-estornos')).toContainText('137,50')
    await foto(page, 'despesas-estornos')
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-fluxo-entradas')).toContainText('137,50', { timeout: 20_000 })
    await expect(page.getByTestId('home-fluxo-estornos')).toContainText('137,50')
    await foto(page, 'home-estornos')
  } finally {
    await app.close()
  }
})
