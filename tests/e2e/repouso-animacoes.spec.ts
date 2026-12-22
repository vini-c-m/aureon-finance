import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

/**
 * H2 no Electron REAL: sem foco o aplicativo entra em repouso (os laços de animação param, as animações CSS pausam) e ao voltar tudo retoma, sem
 * perder nada. Perfil, banco, APPDATA e LOCALAPPDATA DESCARTÁVEIS. Os laços são contados por um contador em `requestAnimationFrame` instalado depois da abertura.
 */
let base: string
test.beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-repouso-'))
})
test.afterEach(() => {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  } catch {
    /* temporário */
  }
})

function abrir(): Promise<ElectronApplication> {
  return electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: {
      ...(process.env as Record<string, string>),
      AUREON_TEST_MODE: 'true',
      AUREON_DISPOSABLE_DB_PATH: path.join(base, 'aureon.db'),
      APPDATA: path.join(base, 'roaming'),
      LOCALAPPDATA: path.join(base, 'local'),
      AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json')
    }
  })
}
const quadrosEm = (page: Page, ms: number) =>
  page.evaluate(async (espera) => {
    const w = window as unknown as { __raf?: number }
    const original = window.requestAnimationFrame.bind(window)
    w.__raf = 0
    window.requestAnimationFrame = (cb) => {
      w.__raf = (w.__raf ?? 0) + 1
      return original(cb)
    }
    await new Promise((r) => setTimeout(r, espera))
    window.requestAnimationFrame = original
    return w.__raf ?? 0
  }, ms)

test('sem foco: laços param e animação CSS pausa; com foco: retomam', async () => {
  test.setTimeout(120_000)
  const app = await abrir()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.waitForTimeout(1500)

    // em uso: o fundo animado e o título em gradiente pedem quadros
    expect(await page.evaluate(() => document.documentElement.dataset['repouso'])).toBe('false')
    const emUso = await quadrosEm(page, 2000)
    expect(emUso).toBeGreaterThan(5)

    // sem foco: repouso
    // Sondas com as CLASSES reais das folhas de estilo: decoração contínua (pausa), indicadores de atividade e animação de entrada (nunca pausam).
    await page.evaluate(() => {
      const criar = (id: string, html: string) => { const d = document.createElement('div'); d.id = id; d.innerHTML = html; d.style.cssText = 'position:fixed;left:0;top:0;width:10px;height:10px'; document.body.appendChild(d) }
      criar('s-marquee', '<div class="marquee marquee--horizontal" style="--duration:5s"><div class="marquee__trilho"></div></div>')
      criar('s-ticker', '<div class="hb-zz5" style="--hb-zz5-dur:5s"><ul class="hb-zz5-list"></ul></div>')
      criar('s-radar', '<div class="rdr-fundo" style="position:relative"></div>')
      criar('s-spinner', '<svg class="documento-estado__spinner" width="10" height="10"></svg>')
      criar('s-barra', '<div class="docs"><div class="progresso-barra progresso-barra--indeterminada"><span class="progresso-barra__preenchimento"></span></div></div>')
      criar('s-entrada', '<div style="animation:retro-rev 30s both">x</div>')
      window.dispatchEvent(new Event('blur'))
    })
    const estadoDe = (id: string, seletor: string, pseudo?: string) => page.evaluate(([i, s, p]) => getComputedStyle(document.getElementById(i as string)!.querySelector(s as string)!, (p as string | undefined) ?? null).animationPlayState, [id, seletor, pseudo] as const)
    const nomeDe = (id: string, seletor: string, pseudo?: string) => page.evaluate(([i, s, p]) => getComputedStyle(document.getElementById(i as string)!.querySelector(s as string)!, (p as string | undefined) ?? null).animationName, [id, seletor, pseudo] as const)
    expect(await page.evaluate(() => document.documentElement.dataset['repouso'])).toBe('true')
    for (const [id, seletor, pseudo] of [['s-marquee', '.marquee__trilho'], ['s-ticker', '.hb-zz5-list'], ['s-radar', '.rdr-fundo', '::after']] as const) {
      expect(await nomeDe(id, seletor, pseudo), id).not.toBe('none')
      expect(await estadoDe(id, seletor, pseudo), id).toBe('paused')
    }
    for (const [id, seletor] of [['s-spinner', 'svg'], ['s-barra', '.progresso-barra__preenchimento'], ['s-entrada', 'div']] as const) {
      expect(await nomeDe(id, seletor), id).not.toBe('none')
      expect(await estadoDe(id, seletor), id).toBe('running')
    }
    await page.waitForTimeout(300) // deixa o último quadro em curso terminar
    const emRepouso = await quadrosEm(page, 2000)
    expect(emRepouso).toBeLessThanOrEqual(2)

    // com foco: tudo retoma
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(await page.evaluate(() => document.documentElement.dataset['repouso'])).toBe('false')
    expect(await estadoDe('s-marquee', '.marquee__trilho')).toBe('running')
    await page.waitForTimeout(300)
    expect(await quadrosEm(page, 2000)).toBeGreaterThan(5)
    // a tela segue utilizável
    await page.getByTestId('nav-adicionar-documentos').click()
    await expect(page.getByRole('button', { name: 'Selecionar documentos' })).toBeVisible()
  } finally {
    await app.close()
  }
})
