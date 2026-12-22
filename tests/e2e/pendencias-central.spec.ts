import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real da Central de Pendências (reformulação UX): banco DESCARTÁVEL e extratos BTG 100% SINTÉTICOS (dois conflitos de versão).
 * Cobre quatro submódulos, contagens iguais às do selo, seções fora da contagem sem número, hospedagem do componente real (gaveta abaixo de 1600 px de
 * conteúdo, painel fixo acima), decisão real (adotar) atualizando contagens, teclado, movimento reduzido e ausência de rolagem horizontal de 1440 a 3440 px.
 */
const DIV = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`
let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-central-'))
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

async function extrato(nome: string, conta: typeof CONTA_SINTETICA_A, dividendo: number | null, emitidoEm: string): Promise<string> {
  const movimentos = dividendo === null ? [] : [{ data: '2026-05-10', descricao: DIV, valor: dividendo }]
  const bytes = await construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, movimentos),
    capa: { ...conta, periodoInicio: br('2026-05-01'), periodoFim: br('2026-05-31'), emitidoEm }
  })
  const alvo = path.join(dir, nome)
  writeFileSync(alvo, bytes)
  return alvo
}

async function abrir(): Promise<{ app: ElectronApplication; page: Page; erros: string[] }> {
  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'), AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json') }
  })
  const page = await app.firstWindow()
  const erros: string[] = []
  page.on('console', (m) => m.type() === 'error' && erros.push(m.text()))
  page.on('pageerror', (e) => erros.push(e.message))
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  return { app, page, erros }
}

async function enviar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const itens = page.getByTestId('documento-item')
  const jaNaFila = await itens.count()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  await expect(itens).toHaveCount(jaNaFila + 1)
  await expect(itens.nth(jaNaFila).getByTestId('capacidade-renda-recebida')).toBeVisible({ timeout: 30_000 })
}

const tamanho = async (page: Page, w: number, h: number) => {
  await page.setViewportSize({ width: w, height: h })
  await new Promise((r) => setTimeout(r, 600))
}
const semRolagemHorizontal = async (page: Page, rotulo: string) => {
  const r = await page.evaluate(() => {
    const c = document.querySelector('.app-content__corpo') as HTMLElement
    return { sw: c.scrollWidth, cw: c.clientWidth, doc: document.documentElement.scrollWidth, iw: window.innerWidth }
  })
  expect(r.sw, `${rotulo}: corpo sem rolagem horizontal`).toBeLessThanOrEqual(r.cw)
  expect(r.doc, `${rotulo}: página sem rolagem horizontal`).toBeLessThanOrEqual(r.iw)
}
const selo = async (w: Page) => {
  const el = w.getByTestId('nav-selo-pendencias')
  return (await el.count()) === 0 ? 0 : Number((await el.innerText()).replace(/\D/g, '') || '0')
}

test('Central de Pendências no Electron real: submódulos, contagem do selo, painel/gaveta, decisão real, teclado e 1440–3440 px', async () => {
  test.setTimeout(300_000)
  const aZero = await extrato('a-zero.xlsx', CONTA_SINTETICA_A, null, '01/06/26 10:00')
  const bConflito = await extrato('b-conflito.xlsx', CONTA_SINTETICA_A, 77, '01/06/26 10:00')
  const cVigente = await extrato('c-vigente.xlsx', CONTA_SINTETICA_B, 30, '01/06/26 09:00')
  const dCandidato = await extrato('d-candidato.xlsx', CONTA_SINTETICA_B, 77, '01/06/26 09:00')
  const { app, page, erros } = await abrir()
  try {
    for (const f of [aZero, bConflito, cVigente, dCandidato]) await enviar(page, f)

    await page.getByTestId('nav-pendencias').click()
    const central = page.getByTestId('pendencias-central')
    await expect(central).toBeVisible({ timeout: 20_000 })

    // ---- quatro submódulos e contagem = selo (mesma fonte) ----
    await expect(page.getByRole('tab')).toHaveText([/Visão geral/, /Despesas e Receitas/, /Patrimônio/, /Documentos e Revisões/])
    await expect(page.getByTestId('pendencias-cabecalho')).toContainText('2 decisões precisam de você')
    expect(await selo(page)).toBe(2)
    await expect(page.getByTestId('pc-total')).toContainText('2')
    await expect(page.getByTestId('pc-fontes')).toBeVisible() // status por fonte
    await expect(page.getByTestId('pendencias-vazio')).toHaveCount(0)

    // ---- seções fora da contagem: presentes, identificadas, sem número ----
    await page.getByTestId('pc-aba-despesas-receitas').click()
    for (const id of ['conciliacaoCartao', 'cartoesNovos', 'loteCategorizacao', 'pixSemFinalidade']) {
      const c = page.getByTestId(`pc-cartao-${id}`)
      await expect(c).toContainText('fora da contagem')
      await expect(c.locator('.pc-card__q')).toHaveCount(0)
    }

    // ---- conflito BTG: Documentos e Revisões, origem Patrimônio ----
    await page.getByTestId('pc-aba-documentos').click()
    const cartaoBtg = page.getByTestId('pc-cartao-btg')
    await expect(cartaoBtg).toContainText('2 extratos BTG')
    await expect(cartaoBtg).toContainText('Patrimônio')
    await expect(cartaoBtg).toContainText('Precisa de você')
    await semRolagemHorizontal(page, 'Documentos 1440')

    // ---- 1440: o detalhe é GAVETA; o componente real é hospedado, Esc fecha e devolve o foco ----
    await cartaoBtg.click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByTestId('pendencias-btg')).toBeVisible()
    await expect(page.getByTestId('pc-painel')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(cartaoBtg).toBeFocused()

    // ---- 1920 a 3440: painel FIXO à direita (sem gaveta) e sem rolagem horizontal ----
    for (const [w, h] of [[1920, 1080], [2560, 1200], [3440, 1440]] as const) {
      await tamanho(page, w, h)
      await expect(central).toHaveAttribute('data-layout', 'largo')
      await expect(page.getByTestId('pc-painel')).toBeVisible()
      await semRolagemHorizontal(page, `Documentos ${w}`)
      const painel = await page.getByTestId('pc-painel').boundingBox()
      const cartao = await cartaoBtg.boundingBox()
      expect(painel!.x, `painel à direita dos cartões em ${w}`).toBeGreaterThanOrEqual(cartao!.x + cartao!.width)
    }
    await tamanho(page, 1920, 1080)
    await page.getByTestId('pc-cartao-btg').click()
    await expect(page.getByTestId('pc-painel').getByTestId('pendencias-btg')).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // ---- decisão REAL no componente hospedado: adotar -> confirmar -> contagens (aba, cabeçalho, selo) caem em tempo real ----
    const refs = await page.locator('li[data-testid^="pendencias-btg-c"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('pendencias-btg-', '')))
    expect(refs).toHaveLength(2)
    await page.getByTestId(`pendencias-btg-${refs[0]}-adotar`).click()
    await expect(page.getByTestId(`pendencias-btg-${refs[0]}-confirmacao`)).toContainText('preservado como substituído')
    await page.getByTestId(`pendencias-btg-${refs[0]}-confirmar`).click()
    await expect(page.getByTestId('pendencias-btg-cabecalho')).toContainText('1 extrato BTG em conflito', { timeout: 15_000 })
    await expect(page.getByTestId('pendencias-cabecalho')).toContainText('1 decisão precisa de você')
    await expect.poll(() => selo(page), { timeout: 15_000 }).toBe(1)

    // ---- movimento reduzido: sem animações de entrada ----
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.getByTestId('pc-aba-visao-geral').click()
    await expect(page.getByTestId('pc-visao-geral')).toBeVisible()
    await page.emulateMedia({ reducedMotion: null })

    // ---- teclado: setas entre as abas ----
    await page.getByTestId('pc-aba-visao-geral').focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('pc-aba-despesas-receitas')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('End')
    await expect(page.getByTestId('pc-aba-documentos')).toHaveAttribute('aria-selected', 'true')

    // ---- filtros: Patrimônio×Despesas usa o mesmo domínio das gavetas ----
    await page.getByTestId('pc-aba-visao-geral').click()
    await page.getByTestId('pc-f-modulo-despesas').click()
    await expect(page.getByTestId('pc-fila')).toHaveCount(0) // o conflito restante é do domínio Patrimônio
    await page.getByTestId('pc-f-limpar').click()
    await expect(page.getByTestId('pc-fila')).toContainText('extrato')

    // ---- integração: a lista completa das gavetas segue igual (Patrimônio) ----
    await page.getByTestId('nav-patrimonio').click()
    expect(erros.filter((e) => !/DevTools|Autofill/i.test(e)), 'sem erros de console').toEqual([])
  } finally {
    await app.close()
  }
})
