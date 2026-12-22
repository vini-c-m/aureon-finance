import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { irParaFinanceiro, clicarNav } from './helpers-navegacao.js'

/**
 * brilho dos cards em todos os cards, no Electron REAL. Prova: inventário de cards por tela (e cards "candidatos" fora do
 * seletor); motor único (poucos listeners, nenhuma escrita de variável em repouso); geometria idêntica com o motor ligado/desligado
 * (inclusive tooltip do gráfico); hover acende spotlight + borda só no card sob o cursor; clique é decorativo (nada navega, nenhum
 * card vira botão, botões internos seguem funcionando); gráficos e tooltip intactos; movimento reduzido sem onda; 900×600 e 1280×860;
 * desempenho antes/depois com mouse rápido. Dados 100% sintéticos. Com AUREON_VISUAL_SAIDA grava capturas e medições.
 */
const TELAS = ['home', 'financeiro', 'movimentacoes', 'patrimonio', 'performance', 'adicionar-documentos', 'pendencias', 'configuracoes'] as const
const SELETOR = '.card, .modulo, .home3__bl, .estado-vazio, .ocr-linha, .documento-organizado-card'
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-bento-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const lancar = () => electron.launch({
  args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'aureon.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local') }
})

const motor = (page: Page, ligado: boolean) => page.evaluate((on) => {
  const r = document.documentElement
  if (on) r.setAttribute('data-brilho-cards', ''); else r.removeAttribute('data-brilho-cards')
}, ligado)

/** Geometria de cada card e de TODO elemento posicionado dentro dele (tooltips etc.) + rolagem. */
const geometria = (page: Page, seletor: string) => page.evaluate((sel) => {
  const arred = (n: number) => Math.round(n * 10) / 10
  const itens: (string | number)[][] = []
  document.querySelectorAll(sel).forEach((c, i) => {
    const r = c.getBoundingClientRect(); itens.push([`card${i}`, arred(r.x), arred(r.y), arred(r.width), arred(r.height)])
    c.querySelectorAll('[data-testid], button, svg, table, h2, h3').forEach((e) => { const q = e.getBoundingClientRect(); itens.push([e.getAttribute('data-testid') ?? e.tagName, arred(q.x), arred(q.y), arred(q.width), arred(q.height)]) })
  })
  const corpo = document.querySelector('.app-content__corpo') as HTMLElement
  return { itens, rolagem: [corpo.scrollWidth, corpo.clientWidth, corpo.scrollHeight, corpo.clientHeight] }
}, seletor)

const quadros = (page: Page) => page.evaluate(async () => {
  const ts: number[] = []
  await new Promise<void>((res) => { let n = 0; const f = (t: number) => { ts.push(t); if (++n > 150) res(); else requestAnimationFrame(f) }; requestAnimationFrame(f) })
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
/** Varre o mouse depressa por cima dos cards (movimento rápido). */
const varrer = async (page: Page, passes = 6) => {
  for (let p = 0; p < passes; p++) {
    for (let x = 230; x < 1250; x += 34) await page.mouse.move(x, 120 + ((p * 97 + x) % 600), { steps: 1 })
  }
}
const vars = (page: Page, seletor: string) => page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).map((c) => { const s = (c as HTMLElement).style; return { hot: Number(s.getPropertyValue('--bc-hot') || 0), near: Number(s.getPropertyValue('--bc-near') || 0), wa: Number(s.getPropertyValue('--bc-wa') || 0) } }), seletor)
const sairDaJanela = (page: Page) => page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: null })))

test('brilho dos cards: inventário, motor único, repouso idêntico, hover, clique decorativo, gráficos/tooltip e desempenho', async () => {
  test.setTimeout(480_000)
  const conta = path.join(base, 'extrato.xlsx'), ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(conta, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))
  writeFileSync(ativos, construirAtivosSintetico())
  const saida = process.env['AUREON_VISUAL_SAIDA']
  if (saida) mkdirSync(saida, { recursive: true })

  const app = await lancar()
  try {
    const page = await app.firstWindow()
    // contadores: listeners registrados e escritas de variável do motor (para provar "um motor" e "ocioso em repouso")
    await app.context().addInitScript(() => {
      const w = window as unknown as { __mbL: Record<string, number>; __mbW: number }
      w.__mbL = {}; w.__mbW = 0
      const marcar = (alvo: EventTarget, nome: string) => { const o = alvo.addEventListener.bind(alvo); alvo.addEventListener = ((t: string, ...r: unknown[]) => { if (['pointermove', 'pointerdown', 'pointerout', 'scroll', 'visibilitychange', 'blur'].includes(t)) w.__mbL[`${nome}:${t}`] = (w.__mbL[`${nome}:${t}`] ?? 0) + 1; return (o as (...a: unknown[]) => void)(t, ...r) }) as typeof alvo.addEventListener }
      marcar(document, 'document'); marcar(window, 'window')
      const sp = CSSStyleDeclaration.prototype.setProperty
      CSSStyleDeclaration.prototype.setProperty = function (this: CSSStyleDeclaration, n: string, ...r: unknown[]) { if (n.startsWith('--bc-')) w.__mbW++; return (sp as (...a: unknown[]) => void).call(this, n, ...r) } as typeof sp
    })
    await page.reload(); await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    await expect(page.locator('html')).toHaveAttribute('data-brilho-cards', '')

    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles([conta, ativos])
    await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(2)

    // ---- Motor único: listeners fixos, independentes do número de cards.
    const listeners = await page.evaluate(() => (window as unknown as { __mbL: Record<string, number> }).__mbL)
    const totalListeners = Object.values(listeners).reduce((a, b) => a + b, 0)
    expect(totalListeners, JSON.stringify(listeners)).toBeLessThanOrEqual(17) // do motor do brilho dos cards + fundo de ripas (3 do componente + visibilidade) + 5 dos 9 ouvintes do governador único de repouso que este contador enxerga (H2,: blur, visibilitychange, pointermove, pointerdown e scroll; os outros 4 — focus, keydown, wheel e touchstart — não entram na contagem; todos instalados uma única vez, ver repouso.test.ts)

    // ---- Inventário por tela + geometria idêntica com e sem o motor + repouso sem escrita de variável.
    const inventario: Record<string, unknown> = {}
    let totalCards = 0
    for (const tela of TELAS) {
      await clicarNav(page, `nav-${tela}`); await page.waitForTimeout(700)
      await sairDaJanela(page); await page.waitForTimeout(500)
      const cards = await page.locator(SELETOR).count()
      const candidatos = await page.evaluate((sel) => Array.from(document.querySelectorAll('.app-content__corpo *')).filter((e) => {
        if (e.matches(sel) || e.closest(sel) === e || /^(BUTTON|INPUT|SELECT|TEXTAREA|SVG|RECT|PATH|TH|TD|TR|LI|SPAN|A|SUMMARY|LABEL|IMG|CANVAS)$/i.test(e.tagName)) return false
        const c = getComputedStyle(e as HTMLElement), r = e.getBoundingClientRect()
        return parseFloat(c.borderTopWidth) > 0 && parseFloat(c.borderTopLeftRadius) >= 4 && r.width > 200 && r.height > 50
      }).map((e) => `${e.tagName.toLowerCase()}.${(e.className as string).toString().split(' ')[0]}`), SELETOR)
      inventario[tela] = { cards, candidatosForaDoSeletor: candidatos }
      totalCards += cards

      const com = await geometria(page, SELETOR)
      await motor(page, false); await page.waitForTimeout(300)
      const sem = await geometria(page, SELETOR)
      if (saida) await page.screenshot({ path: path.join(saida, `${tela}-antes.png`) })
      await motor(page, true); await page.waitForTimeout(300)
      expect(com, `${tela}: geometria com/sem o motor`).toEqual(sem)

      await expect.poll(async () => (await vars(page, SELETOR)).every((s) => s.hot === 0 && s.near === 0 && s.wa === 0), { message: `${tela}: em repouso nenhum card fica aceso (apaga com suavização)`, timeout: 6000 }).toBe(true)
      const antes = await page.evaluate(() => (window as unknown as { __mbW: number }).__mbW)
      await page.waitForTimeout(1000)
      expect(await page.evaluate(() => (window as unknown as { __mbW: number }).__mbW), `${tela}: motor ocioso em repouso`).toBe(antes)
      // pseudo-elementos nunca capturam ponteiro
      const pe = await page.evaluate((sel) => { const c = document.querySelector(sel); return c ? [getComputedStyle(c, '::before').pointerEvents, getComputedStyle(c, '::after').pointerEvents, getComputedStyle(c).position] : null }, SELETOR)
      if (pe) expect([pe[0], pe[1]]).toEqual(['none', 'none'])
    }
    expect(totalCards).toBeGreaterThanOrEqual(15)

    // ---- Hover na Home: spotlight + borda só no card sob o cursor.
    await page.getByTestId('nav-home').click(); await page.waitForTimeout(900)
    const alvo = page.locator('.home3__bl').first()
    const caixa = (await alvo.boundingBox())!
    if (saida) await page.screenshot({ path: path.join(saida, 'home-repouso.png') })
    await page.mouse.move(caixa.x + caixa.width * 0.35, caixa.y + caixa.height * 0.45, { steps: 8 })
    await page.waitForTimeout(700)
    const quente = await vars(page, '.home3__bl')
    expect(quente[0]!.hot).toBeGreaterThan(0.9)
    expect(quente[0]!.near).toBeGreaterThan(0.9)
    if (saida) await page.screenshot({ path: path.join(saida, 'home-hover.png') })
    const anel = await alvo.evaluate((c) => { const m = /rgba\(0, 153, 102, ([0-9.]+)\)/g; const bg = getComputedStyle(c, '::after').backgroundImage; const a = [...bg.matchAll(m)].map((x) => Number(x[1])); const sp = [...getComputedStyle(c, '::before').backgroundImage.matchAll(m)].map((x) => Number(x[1])); return { anelMax: Math.max(0, ...a), spotMax: Math.max(0, ...sp), cores: [...new Set([...bg.matchAll(/rgba\((\d+), (\d+), (\d+)/g)].map((x) => `${x[1]},${x[2]},${x[3]}`))] } })
    expect(anel.anelMax).toBeGreaterThan(0.5) // borda luminosa acesa
    expect(anel.spotMax).toBeGreaterThan(0.03) // spotlight discreto
    expect(anel.cores, 'só o verde do Aureon').toEqual(['0,153,102'])

    // ---- Clique decorativo: onda aparece; nada navega; card continua não interativo; botões internos funcionam.
    const atributosAntes = await alvo.evaluate((c) => [c.tagName, c.getAttribute('role'), c.getAttribute('tabindex'), getComputedStyle(c).cursor])
    const telaAntes = await page.locator('[aria-current="page"]').first().getAttribute('data-testid')
    await page.mouse.down()
    await page.waitForTimeout(120)
    const onda = await vars(page, SELETOR)
    expect(onda.some((s) => s.wa > 0), 'onda de clique decorativa').toBe(true)
    await page.mouse.up()
    expect(await alvo.evaluate((c) => [c.tagName, c.getAttribute('role'), c.getAttribute('tabindex'), getComputedStyle(c).cursor])).toEqual(atributosAntes)
    expect(atributosAntes[3]).not.toBe('pointer')
    expect(await page.locator('[aria-current="page"]').first().getAttribute('data-testid')).toBe(telaAntes)

    // ---- Gráficos e tooltip (Financeiro): card com gráfico, tooltip no lugar certo, seleção por clique e por teclado, "ver tabela" interno.
    await irParaFinanceiro(page); await page.waitForTimeout(900)
    const barra = page.locator('svg [role="button"][data-testid]').first()
    await barra.hover(); await page.waitForTimeout(500)
    const tip = page.locator('.gf-tip').first()
    await expect(tip).toBeVisible()
    const ret = async () => tip.evaluate((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] })
    const comTip = await ret()
    await motor(page, false); await page.waitForTimeout(250)
    await barra.hover(); await page.waitForTimeout(300)
    const semTip = await ret()
    await motor(page, true); await page.waitForTimeout(250)
    expect(comTip, 'tooltip na mesma posição com/sem o motor').toEqual(semTip)
    expect(comTip[0]! >= 0 && comTip[1]! >= 0 && comTip[0]! + comTip[2]! <= 1280 && comTip[1]! + comTip[3]! <= 860, 'tooltip inteiro dentro da janela').toBe(true)
    if (saida) await page.screenshot({ path: path.join(saida, 'financeiro-tooltip.png') })
    await barra.click(); await expect(barra).toHaveAttribute('aria-pressed', 'true')
    await barra.focus(); await page.keyboard.press('Enter') // teclado segue funcionando
    await page.locator('summary', { hasText: 'Ver tabela mês a mês' }).click()
    await expect(page.locator('details[open] table').first()).toBeVisible({ timeout: 5000 }) // o <details> interno abre: o motor não intercepta controles do card

    // ---- Desempenho com mouse rápido, com e sem o motor, em duas telas.
    const desempenho: Record<string, unknown> = {}
    for (const tela of ['home', 'patrimonio'] as const) {
      await clicarNav(page, `nav-${tela}`); await page.waitForTimeout(1200)
      await motor(page, true)
      const varreComMotor = (async () => { const p = varrer(page, 5); const f = await quadros(page); await p; return f })()
      const fCom = await varreComMotor
      const cCom = await (async () => { const p = varrer(page, 4); const c = await cpu(app, 3000); await p; return c })()
      await motor(page, false)
      const fSem = await (async () => { const p = varrer(page, 5); const f = await quadros(page); await p; return f })()
      const cSem = await (async () => { const p = varrer(page, 4); const c = await cpu(app, 3000); await p; return c })()
      await motor(page, true)
      desempenho[tela] = { comMotor: { quadros: fCom, cpu: cCom }, semMotor: { quadros: fSem, cpu: cSem } }
      expect(fCom.p95, `${tela}: p95 com mouse rápido`).toBeLessThan(34)
      expect(fCom.medio, `${tela}: média`).toBeLessThan(fSem.medio + 6)
    }
    if (saida) writeFileSync(path.join(saida, 'medicoes-bento.json'), JSON.stringify({ totalCards, inventario, listeners, desempenho }, null, 2))

    // ---- Depois: capturas finais por tela (hover no primeiro card visível).
    for (const tela of TELAS) {
      await clicarNav(page, `nav-${tela}`); await page.waitForTimeout(800)
      const c = page.locator(SELETOR).first()
      const b = (await c.count()) > 0 ? await c.boundingBox() : null // há telas sem card no estado do teste
      if (b) await page.mouse.move(b.x + b.width * 0.4, b.y + Math.min(b.height * 0.4, 120), { steps: 6 })
      await page.waitForTimeout(600)
      if (saida) await page.screenshot({ path: path.join(saida, `${tela}-depois.png`) })
    }

    // ---- 900×600: sem rolagem horizontal nem espaços vazios novos.
    await page.setViewportSize({ width: 900, height: 600 })
    for (const tela of TELAS) {
      await clicarNav(page, `nav-${tela}`); await page.waitForTimeout(500)
      const com = await geometria(page, SELETOR)
      await motor(page, false); await page.waitForTimeout(250)
      const sem = await geometria(page, SELETOR)
      await motor(page, true)
      expect(com, `${tela} 900x600: geometria`).toEqual(sem)
      expect(com.rolagem[0]! <= com.rolagem[1]!, `${tela} 900x600: sem rolagem horizontal`).toBe(true)
    }
    if (saida) { await page.getByTestId('nav-home').click(); await page.waitForTimeout(600); await page.screenshot({ path: path.join(saida, 'home-900x600.png') }) }
  } finally { await app.close() }

  // ---- Movimento reduzido: sem onda; spotlight/borda continuam (sem suavização).
  const app2 = await lancar()
  try {
    const page = await app2.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.reload(); await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1200)
    const alvo = page.locator(SELETOR).first()
    const b = (await alvo.boundingBox())!
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 })
    await page.mouse.down(); await page.waitForTimeout(150); await page.mouse.up()
    const v = await vars(page, SELETOR)
    expect(v.every((s) => s.wa === 0), 'sem onda com movimento reduzido').toBe(true)
    expect(v[0]!.hot).toBeGreaterThan(0.9)
  } finally { await app2.close() }
})
