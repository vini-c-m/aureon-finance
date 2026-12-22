import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { abrirAppComDadosSinteticos, capturar } from './helpers-insights.js'

/**
 * E2E do movimento das faixas de destaques no Electron real, com banco descartável e dados sintéticos:
 *  - Home "Em movimento" e Despesas "Destaques do mês": Marquee VERTICAL da Magic UI — rolagem contínua (o trilho sobe de forma linear), só vertical,
 *    pausa com o cursor, pausa escolhida (lembrada ao recarregar), movimento reduzido estático;
 *  - Patrimônio "Destaques do patrimônio": Ticker vertical da Hyperblur — com 3 ou mais destaques o letreiro sobe e a linha do meio fica em destaque;
 *    com menos, lista parada;
 *  - o movimento é só CSS (compositor): nenhum `requestAnimationFrame` contínuo do JavaScript enquanto as faixas rolam.
 * Capturas opcionais em AUREON_INSIGHTS_CAPTURAS.
 */
let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-movimento-'))
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[teste] não foi possível limpar ${dir}: ${(e as Error).message}`)
  }
})

/** Deslocamento vertical (px) e x/largura do primeiro trilho/lista animada da faixa, amostrados ao longo do tempo. */
async function amostrar(page: Page, seletor: string, duracaoMs: number, passoMs = 150) {
  const t0 = Date.now()
  const r: Array<{ y: number; x: number; w: number }> = []
  while (Date.now() - t0 < duracaoMs) {
    r.push(await page.locator(seletor).first().evaluate((e) => ({ y: new DOMMatrix(getComputedStyle(e).transform).m42, x: Math.round(e.getBoundingClientRect().x), w: Math.round(e.getBoundingClientRect().width) })))
    await page.waitForTimeout(passoMs)
  }
  return r
}
const TRILHO = (id: string) => `[data-testid="${id}-lista"] > .marquee__trilho`

test('Marquee vertical (Home, Despesas) e Ticker vertical (Patrimônio): rolagem contínua, só vertical, pausas e movimento reduzido', async () => {
  test.setTimeout(240_000)
  const { app, page, erros } = await abrirAppComDadosSinteticos(dir)
  try {
    // ---------- Home ----------
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('insights-home')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('insights-home-pausa')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByTestId('insights-home-lista')).toHaveClass(/marquee--vertical/)
    await page.mouse.move(5, 5) // cursor fora (senão fica pausado)
    const home = await amostrar(page, TRILHO('insights-home'), 3_000)
    // 1) rolagem contínua para cima: o deslocamento só diminui (laço reinicia no máximo uma vez) e anda de forma aproximadamente linear
    const quedas = home.slice(1).filter((a, i) => a.y < home[i]!.y).length
    expect(quedas, `y: ${home.map((a) => a.y.toFixed(1)).join(' ')}`).toBeGreaterThanOrEqual(home.length - 3)
    // 2) só vertical: x e largura do trilho constantes
    expect(new Set(home.map((a) => a.x)).size).toBe(1)
    expect(new Set(home.map((a) => a.w)).size).toBe(1)
    // 3) altura da faixa contida e estável (a mesma da janela de 3 cartões que substitui)
    const alt = await page.getByTestId('insights-home-lista').evaluate((e) => e.getBoundingClientRect().height)
    expect(alt).toBeGreaterThan(250)
    expect(alt).toBeLessThanOrEqual(320)
    // 4) o movimento é só CSS (o componente não tem código por quadro): as animações da faixa são exatamente as duas CSSAnimation `marquee-vertical`
    //    dos trilhos, de transform (executadas pelo navegador, no compositor)
    const animacoes = await page.getByTestId('insights-home-lista').evaluate((el) =>
      el.getAnimations({ subtree: true }).map((a) => ({ tipo: a.constructor.name, nome: (a as CSSAnimation).animationName ?? null, estado: a.playState }))
    )
    expect(animacoes).toEqual([{ tipo: 'CSSAnimation', nome: 'marquee-vertical', estado: 'running' }, { tipo: 'CSSAnimation', nome: 'marquee-vertical', estado: 'running' }])
    await capturar(page, 'marquee-home')

    // 5) pausa ao passar o cursor: o trilho para enquanto o cursor está sobre a faixa
    await page.getByTestId('insights-home').hover()
    await page.waitForTimeout(200)
    const parado = await amostrar(page, TRILHO('insights-home'), 1_200)
    expect(new Set(parado.map((a) => a.y.toFixed(2))).size, 'parado com o cursor em cima').toBe(1)

    // 6) pausa escolhida: parada mesmo com o cursor fora, e lembrada ao recarregar
    await page.getByTestId('insights-home-pausa').click()
    await page.mouse.move(5, 5)
    const pausada = await amostrar(page, TRILHO('insights-home'), 1_500)
    expect(new Set(pausada.map((a) => a.y.toFixed(2))).size).toBe(1)
    await page.reload()
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('insights-home-pausa')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('insights-home-pausa').click() // devolve ao padrão

    // ---------- Patrimônio (Ticker vertical) ----------
    await page.getByTestId('nav-patrimonio').click()
    await expect(page.getByTestId('patrimonio-visao-geral')).toBeVisible({ timeout: 20_000 })
    const pat = page.getByTestId('insights-patrimonio')
    await pat.scrollIntoViewIfNeeded()
    const lista = page.getByTestId('insights-patrimonio-lista')
    await expect(lista).toHaveClass(/hb-zz5/)
    const movimento = await lista.getAttribute('data-movimento')
    if (movimento === 'rolando') {
      await page.mouse.move(5, 5)
      const t = await amostrar(page, '[data-testid="insights-patrimonio-lista"] .hb-zz5-col > .hb-zz5-list', 2_500)
      expect(t[t.length - 1]!.y, 'o letreiro sobe').toBeLessThan(t[0]!.y)
      expect(new Set(t.map((a) => a.x)).size).toBe(1)
      await expect(lista.locator('.hb-zz5-band')).toHaveCount(1) // linha do meio em destaque
      // nenhum texto cortado nem transbordando: em TODAS as linhas (inclusive as da faixa do meio, em negrito) o conteúdo cabe na altura da linha
      const transbordam = await lista.evaluate((el) => [...el.querySelectorAll('.hb-zz5-col .hb-zz5-r')].filter((li) => {
        const h = li.getBoundingClientRect().height
        return [...li.children].some((c) => c.getBoundingClientRect().height > h + 0.5 || (c as HTMLElement).scrollWidth > (c as HTMLElement).clientWidth + 1)
      }).length)
      expect(transbordam, 'linhas do letreiro com conteúdo maior que a linha').toBe(0)
      await pat.hover()
      await page.waitForTimeout(200)
      const p = await amostrar(page, '[data-testid="insights-patrimonio-lista"] .hb-zz5-col > .hb-zz5-list', 1_000)
      expect(new Set(p.map((a) => a.y.toFixed(2))).size, 'letreiro parado com o cursor').toBe(1)
    } else {
      // poucos destaques: lista parada, sem controles de movimento, todos visíveis
      expect(movimento).toBe('estatico')
      await expect(page.getByTestId('insights-patrimonio-pausa')).toHaveCount(0)
      await expect(lista.locator('.hb-zz5-a').first()).toBeVisible()
    }
    await capturar(page, 'ticker-patrimonio')

    // ---------- Despesas ----------
    await page.getByTestId('nav-movimentacoes').click()
    await page.getByTestId('aba-financeiro').click()
    await expect(page.getByTestId('insights-despesas')).toBeVisible({ timeout: 20_000 })
    if ((await page.getByTestId('insights-despesas-lista').getAttribute('data-movimento')) === 'rolando') {
      await page.mouse.move(5, 5)
      const d = await amostrar(page, TRILHO('insights-despesas'), 2_000)
      expect(d[d.length - 1]!.y).toBeLessThan(d[0]!.y)
      expect(new Set(d.map((a) => a.x)).size).toBe(1)
    }
    await capturar(page, 'marquee-despesas')

    // ---------- Movimento reduzido: tudo estático ----------
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.getByTestId('insights-despesas')).toHaveClass(/ins--reduzido/)
    await expect(page.locator(TRILHO('insights-despesas'))).toHaveCount(0)
    await expect(page.getByTestId('insights-despesas-pausa')).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    expect(erros.filter((e) => !/Autofill|DevTools/i.test(e))).toEqual([])
  } finally {
    await app.close()
  }
})
