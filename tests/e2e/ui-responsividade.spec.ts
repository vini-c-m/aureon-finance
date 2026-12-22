import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/**
 * Responsividade do Resumo de Despesas (Mapa de concentração, Calendário de gastos) e das gavetas de pendências de Despesas e Patrimônio, no Electron REAL com banco/perfil
 * descartáveis e % SINTÉTICOS (conta com muitas categorias e dias, grupo em lote, PIX sem finalidade, fatura Santander em revisão, provento BTG a qualificar e
 * posições sem mês informado). Em cada resolução: sem rolagem horizontal na página, nos cartões e nas gavetas; o calendário mostra o valor de todo dia com lançamento sem cortá-lo.
 * Capturas e medidas só com `AUREON_UI_CAPTURAS` apontando para uma pasta FORA do repositório. Requer `npm run build`.
 */
const RESOLUCOES: Array<[number, number]> = [[2560, 1080], [2560, 1440], [1920, 1080], [1600, 900], [1536, 864], [1440, 900], [1366, 768]]
const CAPTURAS = process.env['AUREON_UI_CAPTURAS'] ?? ''

const CATEGORIAS: Array<[string, string]> = [
  ['Alimentação', 'Supermercado'], ['Alimentação', 'Restaurantes'], ['Moradia', 'Condomínio'], ['Moradia', 'Energia elétrica'], ['Transporte', 'Combustível'],
  ['Transporte', 'Aplicativos de transporte'], ['Saúde', 'Farmácia'], ['Saúde', 'Plano de saúde'], ['Lazer e Viagens', 'Passagens aéreas'], ['Educação', 'Cursos'],
  ['Vestuário', 'Roupas'], ['Serviços financeiros', 'Tarifas bancárias'], ['Assinaturas', 'Streaming']
]
const VALORES = [1234.56, 389.9, 1850, 412.37, 298.4, 87.6, 156.3, 980, 2410.75, 650, 245.9, 39.9, 55.9]

let dir: string
test.beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-ui-resp-')) })
test.afterEach(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ } })

const br = (n: number) => n.toFixed(2).replace('.', ',')

async function preparar(): Promise<{ app: ElectronApplication; page: Page }> {
  const linhas: string[][] = [LINHA_SALDO_ANTERIOR]
  // 26 compras únicas em dias diferentes de abril (duas por categoria), valores variados; serão classificadas pela mesma API da tela
  for (let i = 0; i < 26; i++) {
    const dia = String(1 + ((i * 11) % 28)).padStart(2, '0') // 26 dias distintos
    linhas.push([`${dia}/04/2026`, `Compra sintetica ${String(i + 1).padStart(2, '0')}`, `Estabelecimento sintetico ${i + 1}`, `${20000 + i}`, `-${br(VALORES[i % VALORES.length]! * (1 + (i % 3) * 0.37))}`, 'Saída'])
  }
  // grupo em lote: quatro movimentos idênticos não classificados
  for (let i = 0; i < 4; i++) linhas.push([`${String(10 + i).padStart(2, '0')}/04/2026`, 'COMPRA LOTE SINTETICA', 'LOJA LOTE SINTETICA', `${30000 + i}`, '-42,00', 'Saída'])
  // PIX/TED sem finalidade
  linhas.push(['05/04/2026', 'PIX ENVIADO', 'PESSOA UM SINTETICA', '40001', '-150,00', 'Saída'], ['06/04/2026', 'PIX RECEBIDO', 'PESSOA DOIS SINTETICA', '40002', '300,00', 'Entrada'])
  linhas.push(['03/04/2026', 'Entrada sintetica', 'Origem sintetica', '50001', '15.000,00', 'Entrada'])
  const arquivos = {
    conta: path.join(dir, 'conta-sintetica.xlsx'),
    santander: path.join(dir, 'fatura-santander-sintetica.pdf'),
    btg: path.join(dir, 'btg-sintetico.xlsx'),
    ativos: path.join(dir, 'posicoes-sinteticas.xls')
  }
  writeFileSync(arquivos.conta, await construirBancoASintetico(linhas))
  writeFileSync(arquivos.santander, construirFaturaSantanderRevisao({ valorLojaDois: '25,00' }))
  writeFileSync(arquivos.btg, await construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-04-01', fim: '2026-04-30' }, 100, [{ data: '2026-04-10', descricao: 'JUROS S/ CAPITAL S/ EMPRESA TESTE ON      NM - TEST3', valor: 12.53 }]),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/04/26', periodoFim: '30/04/26', emitidoEm: '01/05/26 10:00' }
  }))
  writeFileSync(arquivos.ativos, construirAtivosSintetico())

  const env: Record<string, string | undefined> = {
    ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'), APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
    AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json'), AUREON_SEM_CONFIG_PROJETO: 'true'
  }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`], env })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.getByTestId('nav-adicionar-documentos').click()
  await page.getByTestId('input-arquivo').setInputFiles(Object.values(arquivos))
  for (const nome of Object.values(arquivos).map((a) => path.basename(a))) {
    await expect(page.getByTestId('documento-item').filter({ hasText: nome }).getByTestId('documento-estado')).not.toContainText(/Aguardando|Organizando/, { timeout: 90_000 })
  }
  // classifica as compras únicas pela mesma API da tela (sintético)
  const movs = await page.evaluate(() => window.aureon.movimentacoes.listar())
  for (const m of movs) {
    const n = /Compra sintetica (\d+)/.exec(m.descricao)
    if (!n) continue
    const [categoria, subcategoria] = CATEGORIAS[(Number(n[1]) - 1) % CATEGORIAS.length]!
    const r = await page.evaluate(({ id, categoria, subcategoria }) => window.aureon.classificacao.corrigir({ entidadeDefinitivaId: id, versaoEsperada: 0, categoria: { acao: 'definir', valor: categoria }, subcategoria: { acao: 'definir', valor: subcategoria } } as never), { id: m.id, categoria, subcategoria })
    expect(r).toMatchObject({ sucesso: true })
  }
  return { app, page }
}

/** Elementos que passam da borda direita do contêiner (ou que têm rolagem horizontal própria sem precisar). */
async function estouros(page: Page, seletor: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const raiz = document.querySelector(sel) as HTMLElement | null
    if (!raiz) return [`${sel} ausente`]
    const limite = raiz.getBoundingClientRect().right + 1
    const fora: string[] = []
    if (raiz.scrollWidth > raiz.clientWidth + 1) fora.push(`${sel}: rolagem horizontal (${raiz.scrollWidth}>${raiz.clientWidth})`)
    for (const el of raiz.querySelectorAll<HTMLElement>('*')) {
      if (el.closest('svg') || el.offsetParent === null) continue
      // conteúdo visualmente oculto (ex.: atalhos só de teclado recortados em 1 px) não conta
      let oculto = false
      for (let p = el.parentElement; p && p !== raiz; p = p.parentElement) if (p.getBoundingClientRect().width <= 1) { oculto = true; break }
      if (oculto) continue
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.right > limite) fora.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} passa ${Math.round(r.right - limite)}px`)
    }
    return [...new Set(fora)].slice(0, 12)
  }, seletor)
}

async function registrar(nome: string, dados: unknown) {
  if (CAPTURAS) appendFileSync(path.join(CAPTURAS, 'medidas.jsonl'), JSON.stringify({ nome, ...(dados as object) }) + '\n')
}
async function foto(page: Page, nome: string, alvo?: string) {
  if (!CAPTURAS) return
  if (alvo) await page.locator(alvo).first().screenshot({ path: path.join(CAPTURAS, `${nome}.png`) })
  else await page.screenshot({ path: path.join(CAPTURAS, `${nome}.png`) })
}

async function irParaResumoDespesas(page: Page) {
  await page.getByTestId('nav-movimentacoes').click()
  await page.getByTestId('aba-financeiro').click()
  await expect(page.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 20_000 })
}

async function gaveta(page: Page, abrir: () => Promise<void>, nome: string, rotulo: string) {
  await abrir()
  const g = page.locator('aside.gaveta')
  await expect(g).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1200)
  const medidas = await page.evaluate(() => {
    const g = document.querySelector('aside.gaveta') as HTMLElement
    const c = g.querySelector('.gaveta__corpo') as HTMLElement
    return { largura: Math.round(g.getBoundingClientRect().width), corpoRolagemH: c.scrollWidth > c.clientWidth + 1, corpoAltura: c.scrollHeight }
  })
  const fora = await estouros(page, 'aside.gaveta .gaveta__corpo')
  await registrar(`${rotulo}:${nome}`, { ...medidas, fora })
  await foto(page, `${rotulo}-gaveta-${nome}`, 'aside.gaveta')
  if (medidas.corpoAltura > 900) {
    await page.locator('aside.gaveta .gaveta__corpo').evaluate((c) => c.scrollTo(0, c.scrollHeight / 2))
    await foto(page, `${rotulo}-gaveta-${nome}-meio`, 'aside.gaveta')
  }
  expect.soft(fora, `${rotulo} gaveta ${nome}: sem estouro horizontal`).toEqual([])
  await page.keyboard.press('Escape')
  await expect(g).toHaveCount(0)
}

test('Resumo de Despesas e gavetas de pendências: sem cortes nem rolagem horizontal nas resoluções de referência', async () => {
  test.setTimeout(900_000)
  if (CAPTURAS) mkdirSync(CAPTURAS, { recursive: true })
  const { app, page } = await preparar()
  try {
    for (const [w, h] of RESOLUCOES) {
      const rotulo = `${w}x${h}`
      await page.setViewportSize({ width: w, height: h })
      await irParaResumoDespesas(page)
      await expect(page.getByTestId('mapa-despesas')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('calendario-corpo')).toBeVisible({ timeout: 20_000 })
      await page.waitForTimeout(1500)
      const layout = await page.evaluate(() => {
        const corpo = document.querySelector('.app-content__corpo') as HTMLElement
        const caixa = (id: string) => {
          const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { l: Math.round(r.width), a: Math.round(r.height) }
        }
        const valores = [...document.querySelectorAll<HTMLElement>('.cal__dia--com-lancamento')]
        const valoresVisiveis = valores.filter((d) => d.querySelector('.cal__v')).length
        const valoresCortados = valores.filter((d) => {
          const v = d.querySelector('.cal__v') as HTMLElement | null
          return v ? v.getBoundingClientRect().right > d.getBoundingClientRect().right - 2 : false
        }).length
        const textos = [...document.querySelectorAll('[data-testid="mapa-despesas-area"] svg text')].map((t) => t.textContent ?? '')
        return {
          layout: document.querySelector('[data-testid="grade-despesas-resumo"]')?.getAttribute('data-faixa'),
          corpo: Math.round(corpo.clientWidth),
          paginaRolagemH: corpo.scrollWidth > corpo.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth + 1,
          mapa: caixa('mapa-despesas'), mapaArea: caixa('mapa-despesas-area'), calendario: caixa('calendario-gastos'), dia: caixa('calendario-dia-1'),
          diasComLancamento: valores.length, valoresVisiveis, valoresCortados,
          rotulosMapa: textos.length, rotulosMapaTruncados: textos.filter((t) => t.endsWith('…')).length
        }
      })
      const foraMapa = await estouros(page, '[data-testid="mapa-despesas"]')
      const foraCal = await estouros(page, '[data-testid="calendario-gastos"]')
      await registrar(`${rotulo}:resumo`, { ...layout, foraMapa, foraCal })
      await foto(page, `${rotulo}-despesas-topo`)
      await page.getByTestId('mapa-despesas').scrollIntoViewIfNeeded()
      await page.waitForTimeout(800) // o treemap anima ao mudar de tamanho: captura o estado final
      await foto(page, `${rotulo}-despesas-mapa-viewport`)
      await foto(page, `${rotulo}-mapa`, '[data-testid="mapa-despesas"]')
      await page.getByTestId('calendario-gastos').scrollIntoViewIfNeeded()
      await foto(page, `${rotulo}-calendario`, '[data-testid="calendario-gastos"]')
      expect.soft(layout.paginaRolagemH, `${rotulo}: página sem rolagem horizontal`).toBe(false)
      expect.soft(foraMapa, `${rotulo}: mapa sem estouro`).toEqual([])
      expect.soft(foraCal, `${rotulo}: calendário sem estouro`).toEqual([])
      expect.soft(layout.valoresVisiveis, `${rotulo}: todo dia com lançamento mostra o valor`).toBe(layout.diasComLancamento)
      expect.soft(layout.valoresCortados, `${rotulo}: nenhum valor diário cortado`).toBe(0)

      // gavetas de Despesas (faixa de pendências)
      await page.getByTestId('nav-movimentacoes').click()
      await page.getByTestId('aba-movimentacoes').click()
      await expect(page.getByTestId('faixa-pendencias')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('faixa-pendencias')).not.toHaveAttribute('data-estado', 'carregando', { timeout: 20_000 })
      // a revisão Santander aberta dentro da gaveta (conteúdo mais largo: linhas, valores e escolhas)
      if (await page.getByTestId('faixa-santander').count()) {
        await gaveta(page, async () => {
          await page.getByTestId('faixa-santander').click()
          await page.locator('[data-testid^="pendencia-revisao-santander-abrir-"]').first().click()
        }, 'despesas-santander-revisao-aberta', rotulo)
      }
      // o painel de decisão de um grupo em lote (selects de tipo, categoria e subcategoria)
      if (await page.getByTestId('faixa-lote').count()) {
        await gaveta(page, async () => {
          await page.getByTestId('faixa-lote').click()
          await page.locator('aside.gaveta [data-testid^="lote-grupo-"][data-testid$="-decidir"]').first().click()
          await expect(page.locator('aside.gaveta [data-testid^="lote-grupo-"][data-testid$="-painel"]').first()).toBeVisible()
        }, 'despesas-lote-decidindo', rotulo)
        await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
      }
      const pilulasDespesas = ['santander', 'lote', 'cartoes', 'pagamentos']
      for (const p of pilulasDespesas) {
        if (await page.getByTestId(`faixa-${p}`).count()) await gaveta(page, () => page.getByTestId(`faixa-${p}`).click(), `despesas-${p}`, rotulo)
        if (p === 'lote') { await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click() }
      }

      // gavetas de Patrimônio
      await page.getByTestId('nav-patrimonio').click()
      await page.getByTestId('aba-patrimonio').click()
      await expect(page.getByTestId('faixa-pendencias')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('faixa-pendencias')).not.toHaveAttribute('data-estado', 'carregando', { timeout: 20_000 })
      if (await page.getByTestId('faixa-precisa').count()) await gaveta(page, () => page.getByTestId('faixa-precisa').click(), 'patrimonio-precisa', rotulo)
      // escolher uma opção habilita "Confirmar decisão" (sem confirmar: nada é gravado)
      if (await page.getByTestId('faixa-jcp').count()) {
        await gaveta(page, async () => {
          await page.getByTestId('faixa-jcp').click()
          const confirmar = page.locator('aside.gaveta').getByRole('button', { name: 'Confirmar decisão' }).first()
          await expect(confirmar).toBeDisabled()
          await page.locator('aside.gaveta').getByRole('radio').first().check()
          await page.locator('aside.gaveta [data-testid$="-motivo"]').first().selectOption({ index: 1 })
          await expect(confirmar).toBeEnabled()
        }, 'patrimonio-jcp-escolhido', rotulo)
      }
      for (const p of ['jcp', 'semclass', 'btg']) {
        if (await page.getByTestId(`faixa-${p}`).count()) await gaveta(page, () => page.getByTestId(`faixa-${p}`).click(), `patrimonio-${p}`, rotulo)
      }
      if (await page.getByTestId('patrimonio-fontes-documentos').count()) await gaveta(page, () => page.getByTestId('patrimonio-fontes-documentos').click(), 'patrimonio-fontes', rotulo)
    }
  } finally {
    await app.close()
  }
})
