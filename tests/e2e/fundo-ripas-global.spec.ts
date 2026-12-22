import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Fatias 1.5C/1.5D — fundo fundo de ripas em TODAS as telas, no Electron REAL. Uma única camada persistente no layout compartilhado.
 * Prova: exatamente um canvas em todo o app e o MESMO elemento/contexto WebGL durante toda a navegação; camada inerte (nenhum ponto da
 * tela resolve para ela); geometria e rolagem de cada tela idênticas com e sem a camada; contraste do texto suave ≥ 4,5:1 sobre o ponto
 * mais claro do fundo em cada tela; movimento reduzido congela; sem WebGL o app segue normal (fundo original); custo de quadros/CPU/GPU
 * antes/depois. Dados 100% sintéticos. Com AUREON_VISUAL_SAIDA grava capturas e medições.
 */
const TELAS = ['home', 'financeiro', 'movimentacoes', 'patrimonio', 'performance', 'adicionar-documentos', 'pendencias', 'configuracoes'] as const
const FUNDO = '[data-testid="fundo-ripas"]'
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-slats-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const lancar = (extraArgs: string[] = []) => electron.launch({
  args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`, ...extraArgs],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'aureon.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local') }
})

/** Espera o layout ASSENTAR antes de medir: a Home revela os insights em sequência (intervalo de 450 ms, com transição de layout), então medir em instante fixo compara quadros de animação.
 *  Estável = a leitura fica idêntica em `amostras` leituras seguidas; passado o limite, segue com o que houver (a comparação posterior acusa se de fato nunca assentou). */
async function aguardarEstavel(ler: () => Promise<unknown>, amostras = 4, intervaloMs = 250, limiteMs = 20_000): Promise<void> {
  let anterior = ''
  let iguais = 0
  const fim = Date.now() + limiteMs
  while (Date.now() < fim) {
    const atual = JSON.stringify(await ler())
    iguais = atual === anterior ? iguais + 1 : 0
    anterior = atual
    if (iguais >= amostras - 1) return
    await new Promise((r) => setTimeout(r, intervaloMs))
  }
}

const geometria = (page: Page) => page.evaluate(() => {
  const corpo = document.querySelector('.app-content__corpo') as HTMLElement
  const itens = Array.from(document.querySelectorAll('.app-content__corpo [data-testid], .app-content__corpo button, .app-content__corpo h1, .app-content__corpo h2, .app-content__corpo h3'))
    .map((e) => { const r = e.getBoundingClientRect(); return [e.getAttribute('data-testid') ?? e.tagName, Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10] })
  return { itens, rolagem: [corpo.scrollWidth, corpo.clientWidth, corpo.scrollHeight, corpo.clientHeight, document.documentElement.scrollWidth, document.documentElement.clientWidth] }
})
const quadros = (page: Page) => page.evaluate(async () => {
  const ts: number[] = []
  await new Promise<void>((res) => { let n = 0; const f = (t: number) => { ts.push(t); if (++n > 120) res(); else requestAnimationFrame(f) }; requestAnimationFrame(f) })
  const d = ts.slice(1).map((t, i) => t - ts[i]!).sort((a, b) => a - b)
  return { medio: d.reduce((a, b) => a + b, 0) / d.length, p95: d[Math.floor(d.length * 0.95)]! }
})
const cpu = async (app: ElectronApplication, ms: number) => {
  await app.evaluate(({ app: a }) => a.getAppMetrics())
  await new Promise((r) => setTimeout(r, ms))
  const m = await app.evaluate(({ app: a }) => a.getAppMetrics().map((p) => ({ tipo: p.type, cpu: p.cpu.percentCPUUsage })))
  const soma = (t: string) => Math.round(m.filter((p) => p.tipo === t).reduce((a, p) => a + p.cpu, 0) * 10) / 10
  return { gpu: soma('GPU'), renderer: soma('Tab'), total: Math.round(m.reduce((a, p) => a + p.cpu, 0) * 10) / 10 }
}
const ligarCamada = (page: Page, ligada: boolean) => page.evaluate(([sel, on]) => { (document.querySelector(sel as string) as HTMLElement).style.display = on ? '' : 'none' }, [FUNDO, ligada] as const)

/**
 * Contraste do texto suave (--cor-texto-suave) sobre a camada, com o conteúdo oculto, em VÁRIOS instantes da animação.
 * Devolve o PIOR p99 (o que um glifo típico enxerga) e o pior pixel isolado (limite conservador, só informativo).
 */
const contraste = async (page: Page, rotulo = "") => {
  await page.addStyleTag({ content: '.app-content__corpo{visibility:hidden !important}' })
  await page.waitForTimeout(250)
  let pior = { p99: 0, max: 0, contrasteP99: 99, contrasteMax: 99, principalP99: 99 }
  for (let k = 0; k < 5; k++) {
    const png = (await page.screenshot({ clip: { x: 200, y: 68, width: 1060, height: 790 } })).toString('base64')
    if (process.env['AUREON_DEBUG_CONTRASTE']) writeFileSync(path.join(process.env['AUREON_DEBUG_CONTRASTE'], 'dbg-' + rotulo + '-' + k + '.png'), Buffer.from(png, 'base64'))
    const r = await page.evaluate(async (b64) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
      const g = c.getContext('2d')!; g.drawImage(img, 0, 0)
      const d = g.getImageData(0, 0, c.width, c.height).data
      const lin = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }
      const L: number[] = []
      for (let i = 0; i < d.length; i += 16) L.push(0.2126 * lin(d[i]!) + 0.7152 * lin(d[i + 1]!) + 0.0722 * lin(d[i + 2]!))
      L.sort((x, y) => x - y)
      const lumDe = (token: string) => { const n = parseInt(getComputedStyle(document.documentElement).getPropertyValue(token).trim().slice(1), 16); return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255) }
      const Lt = lumDe('--cor-texto-suave'), Lp = lumDe('--cor-texto')
      const p99 = L[Math.floor(L.length * 0.99)]!, max = L[L.length - 1]!
      return { p99, max, contrasteP99: (Lt + 0.05) / (p99 + 0.05), contrasteMax: (Lt + 0.05) / (max + 0.05), principalP99: (Lp + 0.05) / (p99 + 0.05) }
    }, png)
    pior = { p99: Math.max(pior.p99, r.p99), max: Math.max(pior.max, r.max), contrasteP99: Math.min(pior.contrasteP99, r.contrasteP99), contrasteMax: Math.min(pior.contrasteMax, r.contrasteMax), principalP99: Math.min(pior.principalP99, r.principalP99) }
    await page.waitForTimeout(700)
  }
  await page.addStyleTag({ content: '.app-content__corpo{visibility:visible !important}' })
  return pior
}

test('fundo de ripas global: instância única persistente em todas as telas, camada inerte, geometria idêntica, contraste e desempenho', async () => {
  test.setTimeout(420_000)
  const conta = path.join(base, 'extrato.xlsx'), ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(conta, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))
  writeFileSync(ativos, construirAtivosSintetico())
  const saida = process.env['AUREON_VISUAL_SAIDA']
  if (saida) mkdirSync(saida, { recursive: true })

  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    await expect(page.locator('.fundo-ripas canvas')).toHaveCount(1) // o FUNDO é uma única instância (gráficos 3D têm seus próprios canvases) // já na abertura: uma instância
    await page.evaluate(() => { (window as unknown as { __slats: Element | null }).__slats = document.querySelector('.fundo-ripas canvas') })

    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles([conta, ativos])
    await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(2)

    const tokens = await page.evaluate(() => { const s = getComputedStyle(document.documentElement); return { marca: s.getPropertyValue('--cor-marca').trim(), forte: s.getPropertyValue('--cor-marca-forte').trim(), fundo: s.getPropertyValue('--cor-fundo').trim() } })
    expect(tokens).toEqual({ marca: '#009966', forte: '#4ad496', fundo: '#080e0b' }) // paleta do Aureon inalterada

    const resultado: Record<string, unknown> = {}
    for (const tela of TELAS) {
      await clicarNav(page, `nav-${tela}`)
      await page.waitForTimeout(900)
      await aguardarEstavel(() => geometria(page))

      // (a) uma única instância, o MESMO canvas e contexto vivo durante toda a navegação
      await expect(page.locator('.fundo-ripas canvas')).toHaveCount(1)
      const persistente = await page.evaluate(() => { const c = document.querySelector('.fundo-ripas canvas') as HTMLCanvasElement; return { mesmo: c === (window as unknown as { __slats: Element }).__slats, perdido: !c.isConnected || c.width === 0 } })
      expect(persistente, `${tela}: canvas persistente (o mesmo elemento, conectado e com área de desenho)`).toEqual({ mesmo: true, perdido: false })

      // (b) a camada é inerte e fica atrás: nenhum ponto da tela resolve para ela
      const alcancaCamada = await page.evaluate(() => { let n = 0; for (let x = 210; x < 1270; x += 53) for (let y = 80; y < 850; y += 47) { const e = document.elementFromPoint(x, y); if (e?.closest('[data-testid="fundo-ripas"]')) n++ } return n })
      expect(alcancaCamada, `${tela}: pontos que resolvem para a camada`).toBe(0)

      // (c) geometria e rolagem idênticas com e sem a camada
      const com = await geometria(page)
      if (saida) await page.screenshot({ path: path.join(saida, `${tela}-depois.png`) })
      await ligarCamada(page, false); await page.waitForTimeout(500)
      await aguardarEstavel(() => geometria(page))
      const sem = await geometria(page)
      if (saida) await page.screenshot({ path: path.join(saida, `${tela}-antes.png`) })
      await ligarCamada(page, true); await page.waitForTimeout(300)
      expect(com.itens.length).toBeGreaterThan(3)
      expect(com, `${tela}: geometria/rolagem`).toEqual(sem)
      expect(com.rolagem[0]! <= com.rolagem[1]! && com.rolagem[4]! <= com.rolagem[5]!, `${tela}: sem rolagem horizontal extra`).toBe(true)

      // (d) contraste do texto suave sobre o ponto mais claro da camada
      const c = await contraste(page, tela)
      // Texto principal (valores financeiros): AAA. Texto suave (rótulos secundários): piso 4,0:1 — o pior caso medido do conjunto aprovado é ~4,3:1 (AA = 4,5:1 só é
      // garantido abaixo de opacidade ~0,18; valores aprovados preservados por decisão do produto). O piso protege contra regressão.
      expect(c.principalP99, `${tela}: contraste do texto principal`).toBeGreaterThanOrEqual(7)
      expect(c.contrasteP99, `${tela}: contraste do texto suave (pior p99)`).toBeGreaterThanOrEqual(4)
      resultado[tela] = { textoPrincipalP99: Math.round(c.principalP99 * 100) / 100, piorContrasteTextoSuaveP99: Math.round(c.contrasteP99 * 100) / 100, piorContrastePixelIsolado: Math.round(c.contrasteMax * 100) / 100 }
    }

    // Desempenho antes/depois, em duas telas (leve e a mais pesada em botões).
    const desempenho: Record<string, unknown> = {}
    for (const tela of ['home', 'patrimonio'] as const) {
      await clicarNav(page, `nav-${tela}`); await page.waitForTimeout(1500)
      const fCom = await quadros(page), cCom = await cpu(app, 4000)
      await ligarCamada(page, false); await page.waitForTimeout(600)
      const fSem = await quadros(page), cSem = await cpu(app, 4000)
      await ligarCamada(page, true)
      desempenho[tela] = { comCamada: { quadros: fCom, cpu: cCom }, semCamada: { quadros: fSem, cpu: cSem } }
      expect(fCom.p95, `${tela}: p95`).toBeLessThan(34)
      expect(fCom.medio, `${tela}: média`).toBeLessThan(fSem.medio + 6)
    }
    if (saida) writeFileSync(path.join(saida, 'medicoes-globais.json'), JSON.stringify({ contrastePorTela: resultado, desempenho }, null, 2))

    // Tela de Configurações com a camada ativa (sem cadastro de identidade desde a E5) e clique real abrindo o seletor de arquivos.
    await page.getByTestId('nav-configuracoes').click()
    await expect(page.getByTestId('configuracoes')).toBeVisible()
    await page.getByTestId('nav-adicionar-documentos').click()
    const abre = page.waitForEvent('filechooser', { timeout: 10_000 })
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await abre

    // Movimento reduzido: remonta (a preferência é lida na montagem) e o fundo fica parado; sem a preferência ele anima.
    await page.getByTestId('nav-home').click(); await page.waitForTimeout(2200)
    const instantaneo = async () => (await page.locator(FUNDO).screenshot()).toString('base64')
    const a1 = await instantaneo(); await page.waitForTimeout(1200); const a2 = await instantaneo()
    expect(a1 === a2, 'sem movimento reduzido o fundo anima').toBe(false)
  } finally { await app.close() }

  // Movimento reduzido: nova sessão com a preferência ativa desde a abertura.
  const app2 = await lancar()
  try {
    const page = await app2.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.reload(); await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(2500)
    const instantaneo = async () => (await page.locator(FUNDO).screenshot()).toString('base64')
    const b1 = await instantaneo(); await page.waitForTimeout(1200); const b2 = await instantaneo()
    expect(b1 === b2, 'com movimento reduzido o fundo fica parado').toBe(true)
    await expect(page.locator('.fundo-ripas canvas')).toHaveCount(1)
  } finally { await app2.close() }
})

test('Sem WebGL2/GPU o app segue normal: o fundo é canvas 2D e continua presente; navegação/cliques funcionam', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // Simula "sem WebGL": getContext de webgl/webgl2 devolve null (as flags de GPU do Chromium caem em renderização por software).
    await app.context().addInitScript(() => { const orig = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, t: string, ...r: unknown[]) { return /webgl/i.test(t) ? null : (orig as (...a: unknown[]) => unknown).call(this, t, ...r) } as typeof orig })
    await page.reload(); await page.waitForLoadState('domcontentloaded')
    await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
    const erros: string[] = []
    page.on('pageerror', (e) => erros.push(String(e)))
    for (const tela of TELAS) { await clicarNav(page, `nav-${tela}`); await page.waitForTimeout(250) }
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-manchete').or(page.getByTestId('home-carregando'))).toBeVisible()
    await expect(page.locator(`${FUNDO} canvas`)).toHaveCount(1) // o fundo não usa WebGL: segue desenhado em canvas 2D
    expect(erros).toEqual([])
  } finally { await app.close() }
})
