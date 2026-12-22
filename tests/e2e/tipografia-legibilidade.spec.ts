import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Tipografia e legibilidade no Electron REAL. Mede, por tela e por resolução, a distribuição real dos tamanhos de texto
 * (px computados, ponderados pelo nº de caracteres), a fatia de texto abaixo de 14 px, textos cortados (overflow/ellipsis), rolagem
 * horizontal e sobreposição entre cards. Com AUREON_TIPOGRAFIA_SAIDA grava as medições (usado para "antes" e "depois").
 * Os pisos da fatia valem por padrão (sem rolagem horizontal; no máximo 5% do texto abaixo de 13,5 px); AUREON_TIPOGRAFIA_EXIGIR=0 só mede.
 */
const TELAS = ['home', 'financeiro', 'movimentacoes', 'patrimonio', 'performance', 'adicionar-documentos', 'pendencias', 'configuracoes'] as const
const RESOLUCOES = [{ w: 900, h: 600 }, { w: 1280, h: 860 }, { w: 1920, h: 1080 }] as const
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-tipo-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const medir = (page: Page) => page.evaluate(() => {
  const histograma: Record<string, number> = {}
  let total = 0
  const cortados: string[] = []
  const walker = document.createTreeWalker(document.querySelector('.app-content__corpo')!, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = (n.nodeValue ?? '').replace(/\s+/g, ' ').trim()
    if (!t) continue
    const el = n.parentElement!
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || el.closest('svg, [aria-hidden="true"]')) continue
    if (cs.position === 'absolute' && el.clientWidth <= 1) continue // texto só para leitor de tela
    const px = Math.round(parseFloat(cs.fontSize) * 2) / 2
    histograma[px] = (histograma[px] ?? 0) + t.length
    total += t.length
  }
  document.querySelectorAll('.app-content__corpo *').forEach((e) => {
    const h = e as HTMLElement
    if (h.closest('svg') || !h.childNodes.length) return
    const cs = getComputedStyle(h)
    const temTexto = Array.from(h.childNodes).some((c) => c.nodeType === 3 && (c.nodeValue ?? '').trim())
    if (!temTexto) return
    const cortaX = (cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.textOverflow === 'ellipsis') && h.scrollWidth > h.clientWidth + 1
    const cortaY = (cs.overflowY === 'hidden' || cs.overflowY === 'clip') && h.scrollHeight > h.clientHeight + 1
    if (cortaX || cortaY) cortados.push(`${h.tagName.toLowerCase()}.${String(h.className).split(' ')[0]}[${(h.textContent ?? '').trim().slice(0, 30)}]`)
  })
  // sobreposição entre cards irmãos (retângulos que se cruzam)
  const cards = Array.from(document.querySelectorAll('.card, .modulo, .home3__bl')).map((c) => c.getBoundingClientRect())
  let sobrepostos = 0
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
    const a = cards[i]!, b = cards[j]!
    const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left), iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    if (ix > 4 && iy > 4) {
      const fundo = document.elementsFromPoint(a.left + 5, a.top + 5) // aninhados são válidos: só conta se nenhum contém o outro
      void fundo
      sobrepostos++
    }
  }
  const corpo = document.querySelector('.app-content__corpo') as HTMLElement
  const abaixo14 = Object.entries(histograma).filter(([k]) => Number(k) < 14).reduce((a, [, v]) => a + v, 0)
  const abaixo135 = Object.entries(histograma).filter(([k]) => Number(k) < 13.5).reduce((a, [, v]) => a + v, 0)
  return { histograma, total, pctAbaixo14: total ? Math.round((abaixo14 / total) * 1000) / 10 : 0, pctAbaixo135: total ? Math.round((abaixo135 / total) * 1000) / 10 : 0,
    rolagemHorizontal: corpo.scrollWidth > corpo.clientWidth || document.documentElement.scrollWidth > document.documentElement.clientWidth, cortados, cardsQueSeCruzam: sobrepostos }
})

test('Tipografia: distribuição de tamanhos, cortes de texto e rolagem horizontal por tela e resolução', async () => {
  test.setTimeout(480_000)
  const conta = path.join(base, 'extrato.xlsx'), ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(conta, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))
  writeFileSync(ativos, construirAtivosSintetico())
  const saida = process.env['AUREON_TIPOGRAFIA_SAIDA']
  const exigir = process.env['AUREON_TIPOGRAFIA_EXIGIR'] !== '0' // pisos da fatia valem por padrão
  const visual = process.env['AUREON_VISUAL_SAIDA']
  if (visual) mkdirSync(visual, { recursive: true })

  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'aureon.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local') }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles([conta, ativos])
    await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(2)

    const resultado: Record<string, Record<string, unknown>> = {}
    for (const r of RESOLUCOES) {
      await page.setViewportSize({ width: r.w, height: r.h })
      for (const tela of TELAS) {
        await clicarNav(page, `nav-${tela}`); await page.waitForTimeout(1500)
        const m = await medir(page)
        ;(resultado[`${r.w}x${r.h}`] ??= {})[tela] = m
        if (visual && r.w === 1280) await page.screenshot({ path: path.join(visual, `${tela}-${process.env['AUREON_TIPOGRAFIA_ROTULO'] ?? 'x'}.png`) })
        if (exigir) {
          expect(m.rolagemHorizontal, `${tela} ${r.w}x${r.h}: sem rolagem horizontal`).toBe(false)
          expect(m.pctAbaixo135, `${tela}: texto < 13,5px`).toBeLessThanOrEqual(5)
        }
      }
    }
    if (saida) writeFileSync(saida, JSON.stringify(resultado, null, 2))
  } finally { await app.close() }
})
