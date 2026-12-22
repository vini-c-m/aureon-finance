import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Contraste REAL de cada texto com todos os efeitos ativos (fundo de ripas + brilho dos cards + cards + hover), por tela.
 * Método: coleta cor/tamanho/peso de cada texto visível; esconde TODO texto (color transparent); captura 3 instantes da animação;
 * para cada texto toma o pixel MAIS CLARO sob o seu retângulo e calcula a razão de contraste WCAG. Texto normal exige 4,5:1
 * texto grande (≥ 24px, ou ≥ 18,66px em negrito) exige 3:1. Também mede com o primeiro card sob hover (spotlight + borda acesos).
 */
const TELAS = ['home', 'financeiro', 'movimentacoes', 'patrimonio', 'performance', 'adicionar-documentos', 'pendencias', 'configuracoes'] as const
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-ctr-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

interface Alvo { t: string; x: number; y: number; w: number; h: number; rgb: [number, number, number]; a: number; px: number; peso: number; tag: string }
const coletar = (page: Page) => page.evaluate(() => {
  const out: { t: string; x: number; y: number; w: number; h: number; rgb: [number, number, number]; a: number; px: number; peso: number; tag: string }[] = []
  const walker = document.createTreeWalker(document.querySelector('.app-content__corpo')!, NodeFilter.SHOW_TEXT)
  const vistos = new Set<Element>()
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = (n.nodeValue ?? '').replace(/\s+/g, ' ').trim()
    if (!t) continue
    const el = n.parentElement!
    if (vistos.has(el)) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || el.closest('svg, [aria-hidden="true"]')) continue
    if (cs.position === 'absolute' && el.clientWidth <= 1) continue
    if (el.closest('details:not([open])') && !el.closest('summary')) continue // conteúdo de seção recolhida não é exibido: não há contraste a medir
    if (/^[·•|/–—-]+$/.test(t)) continue // separadores decorativos: isentos (WCAG 1.4.3)
    if (el.closest('button:disabled, [aria-disabled="true"], input:disabled, select:disabled')) continue // componentes inativos: isentos (WCAG 1.4.3)
    const range = document.createRange(); range.selectNodeContents(n)
    const r = range.getBoundingClientRect()
    // faixa central do texto (15%–75% da altura): sublinhados e bordas pontilhadas com a PRÓPRIA cor do texto ficam de fora da medição do fundo
    const faixaY = r.y + r.height * 0.15, faixaH = r.height * 0.6
    if (r.width < 4 || r.height < 4 || r.bottom < 70 || r.top > innerHeight - 4 || r.right > innerWidth - 12 || r.left < 200) continue
    const m = /rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)/.exec(cs.color)
    if (!m) continue
    vistos.add(el)
    out.push({ t: t.slice(0, 28), x: r.x, y: faixaY, w: r.width, h: faixaH, rgb: [Number(m[1]), Number(m[2]), Number(m[3])], a: m[4] === undefined ? 1 : Number(m[4]), px: parseFloat(cs.fontSize), peso: Number(cs.fontWeight) || 400, tag: el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0] })
  }
  return out
})

async function medirTela(page: Page, alvos: Alvo[]) {
  await page.addStyleTag({ content: '*{color:transparent !important;-webkit-text-fill-color:transparent !important;text-shadow:none !important;caret-color:transparent !important} svg text{fill:transparent !important} ::placeholder{color:transparent !important}' }).then(async (h) => {
    const pior: number[] = alvos.map(() => 0)
    for (let k = 0; k < 3; k++) {
      const png = (await page.screenshot()).toString('base64')
      const lums = await page.evaluate(async ([b64, lista]) => {
        const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
        const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(img, 0, 0)
        const lin = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }
        return (lista as { x: number; y: number; w: number; h: number }[]).map((a) => {
          const x0 = Math.max(0, Math.floor(a.x)), y0 = Math.max(0, Math.floor(a.y)), w = Math.min(img.width - x0, Math.ceil(a.w)), hh = Math.min(img.height - y0, Math.ceil(a.h))
          if (w <= 0 || hh <= 0) return 0
          const d = g.getImageData(x0, y0, w, hh).data
          const L: number[] = []
          for (let i = 0; i < d.length; i += 4) L.push(0.2126 * lin(d[i]!) + 0.7152 * lin(d[i + 1]!) + 0.0722 * lin(d[i + 2]!))
          L.sort((p, q) => p - q)
          return L[Math.min(L.length - 1, Math.floor(L.length * 0.99))]!
        })
      }, [png, alvos.map(({ x, y, w, h }) => ({ x, y, w, h }))] as const)
      lums.forEach((l, i) => { pior[i] = Math.max(pior[i]!, l) })
      await page.waitForTimeout(700)
    }
    await h.evaluate((e) => e.remove())
    return pior
  })
  return null
}

/** Versão que devolve as luminâncias (a anterior só ilustra o encadeamento). */
async function luminancias(page: Page, alvos: Alvo[]): Promise<number[]> {
  const estilo = await page.addStyleTag({ content: '*{color:transparent !important;-webkit-text-fill-color:transparent !important;text-shadow:none !important;caret-color:transparent !important} svg text{fill:transparent !important} ::placeholder{color:transparent !important}' })
  const pior: number[] = alvos.map(() => 0)
  try {
    for (let k = 0; k < 3; k++) {
      const png = (await page.screenshot()).toString('base64')
      const lums = await page.evaluate(async ([b64, lista]) => {
        const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
        const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(img, 0, 0)
        const lin = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }
        return (lista as { x: number; y: number; w: number; h: number }[]).map((a) => {
          const x0 = Math.max(0, Math.floor(a.x)), y0 = Math.max(0, Math.floor(a.y)), w = Math.min(img.width - x0, Math.ceil(a.w)), hh = Math.min(img.height - y0, Math.ceil(a.h))
          if (w <= 0 || hh <= 0) return 0
          const d = g.getImageData(x0, y0, w, hh).data
          const L: number[] = []
          for (let i = 0; i < d.length; i += 4) L.push(0.2126 * lin(d[i]!) + 0.7152 * lin(d[i + 1]!) + 0.0722 * lin(d[i + 2]!))
          L.sort((p, q) => p - q)
          return L[Math.min(L.length - 1, Math.floor(L.length * 0.99))]!
        })
      }, [png, alvos.map(({ x, y, w, h }) => ({ x, y, w, h }))] as const)
      lums.forEach((l, i) => { pior[i] = Math.max(pior[i]!, l) })
      await page.waitForTimeout(700)
    }
  } finally { await estilo.evaluate((e) => e.remove()) }
  return pior
}
void medirTela

const lin = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }
const lumCor = (rgb: [number, number, number]) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
const razao = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

test('Contraste real de todos os textos, com fundo de ripas + brilho dos cards + hover, por tela', async () => {
  test.setTimeout(480_000)
  const conta = path.join(base, 'extrato.xlsx'), ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(conta, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))
  writeFileSync(ativos, construirAtivosSintetico())
  const saida = process.env['AUREON_CONTRASTE_SAIDA']
  const exigir = process.env['AUREON_CONTRASTE_EXIGIR'] !== '0' // 4,5:1 (texto normal) e 3:1 (texto grande) valem por padrão

  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'aureon.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local') }
  })
  const relatorio: Record<string, unknown> = {}
  const reprovados: string[] = []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles([conta, ativos])
    await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(2)

    for (const estado of ['repouso', 'hover'] as const) {
      for (const tela of TELAS) {
        await clicarNav(page, `nav-${tela}`); await page.waitForTimeout(2200) // intro/contagens concluídas
        if (estado === 'hover') {
          const c = page.locator('.card, .modulo, .home3__bl').first()
          const b = (await c.count()) > 0 ? await c.boundingBox() : null
          if (!b) continue
          await page.mouse.move(b.x + b.width * 0.4, b.y + Math.min(b.height * 0.4, 100), { steps: 6 }); await page.waitForTimeout(700)
        } else { await page.mouse.move(100, 500); await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: null }))); await page.waitForTimeout(2800) }
        const alvos = await coletar(page)
        const lums = await luminancias(page, alvos)
        const linhas = alvos.map((a, i) => {
          const lt = lumCor(a.rgb), lb = lums[i]!
          const compostoLt = a.a < 1 ? lt * a.a + lb * (1 - a.a) : lt
          const grande = a.px >= 24 || (a.px >= 18.66 && a.peso >= 700)
          return { ...a, contraste: razao(compostoLt, lb), exigido: grande ? 3 : 4.5 }
        })
        const piores = [...linhas].sort((p, q) => p.contraste - q.contraste).slice(0, 4)
        relatorio[`${estado}:${tela}`] = { textos: linhas.length, minimo: Math.round(Math.min(...linhas.map((l) => l.contraste)) * 100) / 100, piores: piores.map((p) => `${p.tag} "${p.t}" ${Math.round(p.contraste * 100) / 100} (exige ${p.exigido}; ${p.px}px; rgb ${p.rgb.join(',')})`) }
        for (const l of linhas) if (l.contraste < l.exigido) reprovados.push(`${estado}:${tela} ${l.tag} "${l.t}" ${Math.round(l.contraste * 100) / 100} < ${l.exigido} rgb(${l.rgb.join(",")}) ${l.px}px`)
      }
    }
  } finally { await app.close() }
  if (saida) writeFileSync(saida, JSON.stringify({ relatorio, reprovados }, null, 2))
  if (exigir) expect(reprovados, reprovados.slice(0, 12).join('\n')).toEqual([])
})
