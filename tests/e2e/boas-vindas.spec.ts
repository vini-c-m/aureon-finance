import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { abrirSecoesPatrimonio } from './helpers-patrimonio.js'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Fatias 1.5I/1.5J — recepção (boas-vindas) no Electron REAL (e, com AUREON_PACKAGED_EXE, no aplicativo empacotado).
 * REGRAS: (1) aparece a CADA execução real (fechou por completo e abriu de novo → aparece de novo, com o MESMO perfil e o MESMO banco) e NÃO reaparece por
 * recarga, navegação, filtros, minimizar/maximizar/restaurar; nada persistente marca "já viu". (2) PERMANECE até o usuário clicar em ENTRAR — nenhum
 * temporizador a encerra (nem com movimento reduzido); não existe mais "Pular". Banco descartável vazio. `AUREON_BOAS_VINDAS=sim` liga a tela em modo de
 * teste (os demais E2E, que clicam direto na Home, não a veem); `sempre` a repete a cada carga (emular mídia/WebGL e recarregar).
 */
const SAIDA = process.env['AUREON_VISUAL_SAIDA']
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-abertura-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const EXE = process.env['AUREON_PACKAGED_EXE']
/** Mesmo `perfil` e mesmo banco em TODAS as execuções de um teste: reabrir é reabrir o aplicativo do usuário, não uma instalação nova. */
const lancar = (extra: Record<string, string> = {}, args: string[] = []) => electron.launch({
  ...(EXE ? { executablePath: EXE } : {}),
  args: [...(EXE ? [] : [path.resolve(process.cwd(), 'dist-electron/main/index.js')]), `--user-data-dir=${path.join(base, 'perfil')}`, ...args],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_BOAS_VINDAS: 'sim', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'a.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json'), ...extra }
})
const homeVisivel = (page: Page) => page.locator('.app-content__corpo[data-tela="home"]')
const abertura = (page: Page) => page.getByTestId('abertura')
const entrar = (page: Page) => page.getByTestId('abertura-entrar')

/** Console: nenhum erro durante a recepção e a transição. */
function vigiarConsole(page: Page) {
  const erros: string[] = []
  page.on('pageerror', (e) => erros.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error') erros.push('console: ' + m.text()) })
  return erros
}
async function abrir(app: ElectronApplication, largura = 1280, altura = 800) {
  const page = await app.firstWindow()
  await page.setViewportSize({ width: largura, height: altura })
  return page
}
/** Clica em ENTRAR e espera a Home; devolve quanto durou da ação até a Home visível (ms). */
async function entrarNaHome(page: Page) {
  await expect(entrar(page)).toBeEnabled({ timeout: 15_000 })
  const t0 = Date.now()
  await entrar(page).click()
  await expect(abertura(page)).toHaveCount(0, { timeout: 15_000 })
  await expect(homeVisivel(page)).toHaveCount(1)
  return Date.now() - t0
}

test('captura: recepção após vários segundos, transição e Home', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await abrir(app)
    await expect(abertura(page)).toBeVisible({ timeout: 10_000 })
    const t0 = Date.now()
    const foto = async (nome: string) => { if (SAIDA) { mkdirSync(SAIDA, { recursive: true }); await page.screenshot({ path: path.join(SAIDA, `${nome}.png`) }) } }
    for (const [ms, nome] of [[500, 'recepcao-0500ms'], [1500, 'recepcao-1500ms'], [3000, 'recepcao-3s'], [8000, 'recepcao-8s']] as const) {
      const resta = ms - (Date.now() - t0)
      if (resta > 0) await page.waitForTimeout(resta)
      await foto(nome)
    }
    await expect(abertura(page)).toBeVisible()
    await entrar(page).click()
    await page.waitForTimeout(120)
    await foto('transicao-120ms')
    await expect(abertura(page)).toHaveCount(0, { timeout: 10_000 })
    await foto('home')
  } finally { await app.close() }
})

test('REGRA: aparece a cada execução real (fechar por completo e reabrir) e NUNCA por recarga, navegação, filtros, minimizar/maximizar/restaurar', async () => {
  test.setTimeout(300_000)
  for (const execucao of [1, 2, 3]) {
    const app = await lancar() // MESMO perfil e MESMO banco nas três execuções
    try {
      const page = await abrir(app)
      const erros = vigiarConsole(page)
      await expect(abertura(page)).toBeVisible({ timeout: 15_000 }) // aparece em TODA execução
      await page.waitForTimeout(2500)
      await expect(abertura(page)).toBeVisible() // e fica até o clique
      await entrarNaHome(page)
      expect(erros, `erros de console na execução ${execucao}`).toEqual([])

      for (const nav of ['nav-patrimonio', 'nav-financeiro', 'nav-movimentacoes', 'nav-performance', 'nav-home']) {
        await clicarNav(page, nav)
        await page.waitForTimeout(150)
        await expect(abertura(page)).toHaveCount(0)
      }
      await page.getByTestId('botao-ocultar-valores').click()
      await page.getByTestId('botao-ocultar-valores').click()
      await expect(abertura(page)).toHaveCount(0)

      // minimizar/restaurar e maximizar/restaurar: não reaparece
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.minimize() })
      await page.waitForTimeout(400)
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.restore(); w.show() })
      await page.waitForTimeout(500)
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.maximize() })
      await page.waitForTimeout(500)
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.unmaximize() })
      await page.waitForTimeout(500)
      await expect(abertura(page)).toHaveCount(0)

      // recarregar a janela (mesmo processo): não reaparece — o estado é do PROCESSO, não da página
      await page.reload()
      await page.waitForLoadState('domcontentloaded')
      await expect(homeVisivel(page)).toHaveCount(1, { timeout: 15_000 })
      await page.waitForTimeout(600)
      await expect(abertura(page)).toHaveCount(0)

      // nada persistente marca "já viu"
      const chaves = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)])
      expect(chaves.filter((k) => /abertura|boas|welcome|splash|visto|seen|recep/i.test(k)), 'nenhuma chave de armazenamento para a recepção').toEqual([])
    } finally { await app.close() } // fecha o aplicativo POR COMPLETO (o processo termina)
  }
})

test('Sem a variável de teste o app abre direto na Home (os demais E2E dependem disso)', async () => {
  test.setTimeout(120_000)
  const app = await lancar({ AUREON_BOAS_VINDAS: '' })
  try {
    const page = await abrir(app)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 15_000 })
    await expect(abertura(page)).toHaveCount(0)
  } finally { await app.close() }
})

test('PERMANÊNCIA: sem Pular, com ENTRAR visível; continua na tela após 2, 5 e 10 s; nenhuma navegação automática; Esc/Espaço globais não fecham', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await abrir(app)
    const erros = vigiarConsole(page)
    await expect(abertura(page)).toBeVisible({ timeout: 15_000 })
    const t0 = Date.now()
    await expect(entrar(page)).toBeVisible()
    await expect(entrar(page)).toHaveAttribute('role', 'button') // o card inteiro é a entrada (o botão ENTRAR fixo saiu)
    await expect(page.getByTestId('abertura-estado')).toHaveText('Pronto para começar')
    await expect(page.getByTestId('abertura-dica')).toHaveText('Clique no card')
    expect(await page.getByText(/pular/i).count(), 'o botão PULAR não existe mais').toBe(0)
    expect(await page.getByRole('button', { name: /entrar/i }).count(), 'um único ENTRAR (substituído, não duplicado)').toBe(1)
    await expect(page.getByTestId('abertura-titulo')).toBeVisible()
    for (const s of [2, 5, 10]) {
      const resta = s * 1000 - (Date.now() - t0)
      if (resta > 0) await page.waitForTimeout(resta)
      await expect(abertura(page), `recepção ainda aberta após ${s} s`).toBeVisible()
      await expect(abertura(page)).toHaveAttribute('data-fase', 'abertura')
      expect(await page.locator('.app-content__corpo').count(), `nenhum módulo financeiro montado após ${s} s`).toBe(0)
      await expect(page.getByTestId('abertura-titulo')).toContainText('Bem-vindo ao Aureon Finance') // saudação continua legível (o BlurText inclui uma cópia só para leitores de tela)
      await expect(page.getByAltText('Aureon Finance')).toBeVisible() // logo continua
    }
    await page.keyboard.press('Escape'); await page.keyboard.press('Space')
    await page.waitForTimeout(400)
    await expect(abertura(page)).toBeVisible()
    expect(erros).toEqual([])
  } finally { await app.close() }
})

test('ENTRAR não fica sob os controles do Windows nem dentro da região arrastável, em 900×600, 1280×860 e maximizada', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await abrir(app, 1280, 860)
    await expect(entrar(page)).toBeVisible({ timeout: 15_000 })
    const verificar = async (rotulo: string) => {
      await page.waitForTimeout(300)
      const r = await entrar(page).evaluate((el) => {
        const b = el.getBoundingClientRect()
        const topo = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
        const barra = document.querySelector('[data-testid="barra-titulo"]')!.getBoundingClientRect()
        let el2: Element | null = el, drag = false
        while (el2) { if (getComputedStyle(el2).getPropertyValue('-webkit-app-region') === 'drag') drag = true; el2 = el2.parentElement }
        return { x: b.x, y: b.y, w: b.width, h: b.height, vw: innerWidth, vh: innerHeight, ehOBotao: topo === el || el.contains(topo), barraBase: barra.bottom, drag }
      })
      expect(r.ehOBotao, `${rotulo}: o ponto central de ENTRAR pertence ao próprio botão (nada o encobre)`).toBe(true)
      expect(r.y, `${rotulo}: ENTRAR abaixo da faixa de título/controles nativos`).toBeGreaterThanOrEqual(r.barraBase)
      expect(r.x + r.w, `${rotulo}: ENTRAR inteiro dentro da janela (não cortado)`).toBeLessThanOrEqual(r.vw)
      expect(r.y + r.h).toBeLessThanOrEqual(r.vh)
      expect(r.h, 'alvo de clique confortável').toBeGreaterThanOrEqual(36)
      expect(r.drag, `${rotulo}: ENTRAR fora de região arrastável`).toBe(false)
    }
    await verificar('1280×860')
    await page.setViewportSize({ width: 900, height: 600 }); await verificar('900×600')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.maximize() }); await verificar('maximizada')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.unmaximize() })
    await page.waitForTimeout(400)
    await expect(abertura(page)).toBeVisible()
  } finally { await app.close() }
})

test('ENTRAR por teclado (Enter e Espaço): o botão nasce focado e inicia a transição; a Home aparece uma única vez', async () => {
  test.setTimeout(180_000)
  for (const tecla of ['Enter', 'Space'] as const) {
    const app = await lancar()
    try {
      const page = await abrir(app)
      await expect(entrar(page)).toBeFocused({ timeout: 15_000 })
      await page.keyboard.press(tecla)
      await expect(abertura(page)).toHaveCount(0, { timeout: 15_000 })
      await expect(homeVisivel(page)).toHaveCount(1)
      await expect(page.locator('.app-content__corpo')).toHaveCount(1) // sem Home duplicada
      await page.getByTestId('nav-patrimonio').click()
      await abrirSecoesPatrimonio(page)
      await expect(page.locator('.app-content__corpo[data-tela="patrimonio"]')).toHaveCount(1)
    } finally { await app.close() }
  }
})

test('Cliques repetidos em ENTRAR não duplicam a ação (uma única Home, um único fundo)', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await abrir(app)
    await expect(entrar(page)).toBeEnabled({ timeout: 15_000 })
    await entrar(page).evaluate((el) => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click() })
    await expect(abertura(page)).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('.app-content__corpo')).toHaveCount(1)
    await expect(page.getByTestId('fundo-ripas')).toHaveCount(1)
  } finally { await app.close() }
})

test('Inicialização lenta: ENTRAR preserva a intenção ("PREPARANDO…"), a Home não monta antes da hora e a entrada conclui sozinha quando fica pronto', async () => {
  test.setTimeout(120_000)
  const app = await lancar({ AUREON_TEST_HEALTH_ATRASO_MS: '4000' })
  try {
    const page = await abrir(app)
    await expect(entrar(page)).toBeEnabled({ timeout: 15_000 })
    const t0 = Date.now()
    await entrar(page).click()
    await expect(abertura(page)).toHaveAttribute('data-fase', 'preparando')
    await expect(entrar(page)).toBeDisabled()
    await expect(entrar(page)).toHaveAttribute('aria-busy', 'true')
    await expect(page.getByTestId('abertura-estado')).toHaveText('Preparando seu ambiente')
    await page.waitForTimeout(1800)
    await expect(abertura(page)).toHaveAttribute('data-fase', 'preparando')
    expect(await page.locator('.app-content__corpo').count(), 'a Home ainda não foi montada').toBe(0)
    await expect(abertura(page)).toHaveCount(0, { timeout: 15_000 }) // conclui sem novo clique
    await expect(homeVisivel(page)).toHaveCount(1)
    expect(Date.now() - t0, 'só entrou depois do preparo (≥ 4 s)').toBeGreaterThanOrEqual(3800)
  } finally { await app.close() }
})

test('Falha na preparação: erro compreensível, sem detalhes internos, com "Tentar novamente" e "Entrar mesmo assim" (o usuário nunca fica preso)', async () => {
  test.setTimeout(180_000)
  // 1) uma falha: "Tentar novamente" resolve
  let app = await lancar({ AUREON_TEST_HEALTH_FALHAS: '1' })
  try {
    const page = await abrir(app)
    await expect(entrar(page)).toBeEnabled({ timeout: 15_000 })
    await entrar(page).click()
    await expect(abertura(page)).toHaveAttribute('data-fase', 'erro')
    const msg = await page.getByTestId('abertura-erro').innerText()
    expect(msg).toContain('Não foi possível preparar o ambiente agora')
    expect(msg).not.toMatch(/falha-simulada|Error|\\|\/Users|undefined/)
    await expect(page.getByTestId('abertura-tentar-novamente')).toBeFocused()
    await page.getByTestId('abertura-tentar-novamente').click()
    await expect(abertura(page)).toHaveCount(0, { timeout: 15_000 })
    await expect(homeVisivel(page)).toHaveCount(1)
  } finally { await app.close() }
  // 2) falhas repetidas: "Entrar mesmo assim" abre o app (que tem seus próprios estados de erro)
  app = await lancar({ AUREON_TEST_HEALTH_FALHAS: '5' })
  try {
    const page = await abrir(app)
    await expect(entrar(page)).toBeEnabled({ timeout: 15_000 })
    await entrar(page).click()
    await expect(abertura(page)).toHaveAttribute('data-fase', 'erro')
    await page.getByTestId('abertura-tentar-novamente').click()
    await expect(abertura(page)).toHaveAttribute('data-fase', 'erro')
    await page.getByTestId('abertura-entrar-mesmo-assim').click()
    await expect(abertura(page)).toHaveCount(0, { timeout: 15_000 })
    await expect(homeVisivel(page)).toHaveCount(1)
  } finally { await app.close() }
})

test('Movimento reduzido: conteúdo direto, SEM saída automática (continua até ENTRAR) e a troca para a Home é imediata', async () => {
  test.setTimeout(120_000)
  const app = await lancar({ AUREON_BOAS_VINDAS: 'sempre' }) // modo de teste: repete a recepção a cada carga, para emular a mídia antes de carregar
  try {
    const page = await abrir(app)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
    await expect(abertura(page)).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('abertura-titulo')).toHaveText('Bem-vindo ao Aureon Finance')
    expect(await page.locator('[data-testid="abertura-titulo"] span').count()).toBe(0) // sem BlurText
    await page.waitForTimeout(4000)
    await expect(abertura(page)).toBeVisible() // movimento reduzido NÃO pula a recepção
    await expect(abertura(page)).toHaveAttribute('data-fase', 'abertura')
    const t0 = Date.now()
    await entrar(page).click()
    await expect(abertura(page)).toHaveCount(0, { timeout: 5_000 })
    expect(Date.now() - t0).toBeLessThan(1500)
    await expect(homeVisivel(page)).toHaveCount(1)
  } finally { await app.close() }
})

test('Sem WebGL: a recepção não depende de GPU (a fumaça é canvas 2D), funciona, permanece e ENTRAR abre a Home', async () => {
  test.setTimeout(120_000)
  const app = await lancar({ AUREON_BOAS_VINDAS: 'sempre' })
  await app.context().addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, t: string, ...r: unknown[]) {
      if (/webgl/i.test(t)) return null
      return (orig as (...a: unknown[]) => unknown).call(this, t, ...r)
    } as typeof orig
  })
  try {
    const page = await abrir(app)
    await page.reload() // a partir daqui todo getContext('webgl*') devolve null
    await page.waitForLoadState('domcontentloaded')
    const erros = vigiarConsole(page)
    await expect(abertura(page)).toBeVisible({ timeout: 15_000 })
    await expect(abertura(page)).toHaveAttribute('data-fundo', 'fumaca') // o fundo da abertura usa canvas 2D, não WebGL
    expect(await page.locator('.abertura canvas').count()).toBe(1)
    await page.waitForTimeout(3000)
    await expect(abertura(page)).toBeVisible()
    await entrarNaHome(page)
    // sem WebGL o fundo de ripas (fundo do app, já existente, protegido por limite de falha) loga o erro do OGL; a recepção em si não gera erros
    expect(erros.filter((e) => !/WebGL|webgl|GPU|setting 'renderer'/i.test(e))).toEqual([])
  } finally { await app.close() }
})

type Cont = { criados: number; liberados: number; desenhoAbertura: number; desenhoOutros: number }
const instrumentar = (app: ElectronApplication) => app.context().addInitScript(() => {
  const w = window as unknown as { __g: Cont }
  w.__g = { criados: 0, liberados: 0, desenhoAbertura: 0, desenhoOutros: 0 }
  const orig = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, t: string, ...r: unknown[]) {
    if (/webgl/i.test(t) && this.isConnected) w.__g.criados++
    return (orig as (...a: unknown[]) => unknown).call(this, t, ...r)
  } as typeof orig
  const ge = WebGL2RenderingContext.prototype.getExtension
  WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, nome: string) {
    const ext = ge.call(this, nome) as { loseContext?: () => void; __p?: boolean } | null
    if (nome === 'WEBGL_lose_context' && ext && !ext.__p) {
      const lose = ext.loseContext!.bind(ext)
      ext.loseContext = () => { w.__g.liberados++; lose() }
      ext.__p = true
    }
    return ext as never
  } as typeof ge
  for (const nome of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced'] as const) {
    const p = WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => void>
    const f = p[nome]
    if (!f) continue
    p[nome] = function (this: WebGL2RenderingContext, ...a: unknown[]) {
      if ((this.canvas as HTMLCanvasElement).closest?.('.abertura')) w.__g.desenhoAbertura++; else w.__g.desenhoOutros++
      return f.apply(this, a)
    }
  }
})
/** Lê os contadores; se o documento estiver em transição repete até existirem — nunca devolve `undefined`. */
const cont = async (page: Page): Promise<Cont> => {
  for (let i = 0; i < 20; i++) {
    const g = await page.evaluate(() => (window as unknown as { __g?: Cont }).__g).catch(() => undefined)
    if (g) return g
    await page.waitForTimeout(100)
  }
  throw new Error('contadores de WebGL indisponíveis')
}

test('Desempenho na ESPERA: CPU/FPS/memória estáveis por ~25 s (sem vazamento) e, depois de ENTRAR, recursos liberados', async () => {
  test.setTimeout(240_000)
  const app = await lancar()
  await instrumentar(app)
  try {
    const page = await abrir(app)
    const erros = vigiarConsole(page)
    await expect(abertura(page)).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(3000) // animações iniciais concluídas
    expect(await page.locator('.abertura canvas').count(), 'um único canvas (a fumaça) na recepção').toBe(1)
    expect(await page.getByTestId('fundo-ripas').count(), 'sem segundo fundo animado durante a recepção').toBe(0)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable'); await cdp.send('HeapProfiler.enable')
    const m = async () => Object.fromEntries(((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map((x) => [x.name, x.value]))
    const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return ((await m())['JSHeapUsedSize'] ?? 0) / 1048576 }
    const fps = () => page.evaluate(() => new Promise<number>((res) => { let n = 0; const ini = performance.now(); const f = () => { n++; if (performance.now() - ini < 1000) requestAnimationFrame(f); else res(Math.round(n)) }; requestAnimationFrame(f) }))
    const heap0 = await heap(); const fps0 = await fps()
    const c0 = await m(); await page.waitForTimeout(5000); const c1 = await m()
    await page.waitForTimeout(15_000)
    const heap1 = await heap(); const fps1 = await fps()
    const dom = await page.evaluate(() => document.querySelectorAll('*').length)
    await expect(abertura(page)).toBeVisible() // ~25 s depois, continua
    const gEspera = await cont(page)

    await entrar(page).click()
    await expect(abertura(page)).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('.app-content__corpo')).toHaveCount(1)
    await expect(page.getByTestId('fundo-ripas')).toHaveCount(1)
    expect(await page.locator('.abertura canvas').count()).toBe(0)
    await page.waitForTimeout(1200)
    expect(await page.locator('.abertura canvas').count(), 'a fumaça saiu do DOM (laço de desenho cancelado)').toBe(0)
    expect(erros).toEqual([])
    expect(heap1 - heap0, 'sem vazamento de memória JS durante a espera (MB)').toBeLessThan(3)

    const r = {
      esperaSegundos: 25,
      contextosWebglNaEspera: gEspera.criados, // a fumaça é canvas 2D: deve ser 0
      fpsNaEspera: { inicio: fps0, fim: fps1 },
      cpuEspera_5s_ms: Math.round(((c1['TaskDuration'] ?? 0) - (c0['TaskDuration'] ?? 0)) * 1000),
      heapJsMB: { inicio: Math.round(heap0 * 10) / 10, fim: Math.round(heap1 * 10) / 10, crescimento: Math.round((heap1 - heap0) * 10) / 10 },
      nosDom: dom,
      canvasDaAberturaAposEntrar: await page.locator('.abertura canvas').count()
    }
    console.log('METRICAS ' + JSON.stringify(r))
    if (SAIDA) { mkdirSync(SAIDA, { recursive: true }); writeFileSync(path.join(SAIDA, 'metricas-espera.json'), JSON.stringify(r, null, 2)) }
  } finally { await app.close() }
})

test('Tempo de ENTRAR até a Home interativa (preparo + fade) e Home responde', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await abrir(app)
    const dur = await entrarNaHome(page)
    const t0 = Date.now()
    await page.getByTestId('nav-patrimonio').click()
    await abrirSecoesPatrimonio(page)
    await expect(page.locator('.app-content__corpo[data-tela="patrimonio"]')).toHaveCount(1)
    const nav = Date.now() - t0
    console.log(`ENTRAR_ATE_HOME ${dur}ms; navegação pós-Home ${nav}ms`)
    if (SAIDA) { mkdirSync(SAIDA, { recursive: true }); writeFileSync(path.join(SAIDA, 'tempo-entrar.json'), JSON.stringify({ entrarAteHomeMs: dur, primeiraNavegacaoMs: nav }, null, 2)) }
    expect(dur).toBeLessThan(2500)
  } finally { await app.close() }
})

test('Contraste (WCAG ≥ 4,5:1) dos textos e do botão sobre o vidro: pior caso de fundo (percentil 99), em vários instantes', async () => {
  test.setTimeout(180_000)
  const app = await lancar({ AUREON_BOAS_VINDAS: 'sempre' }) // repete a recepção a cada carga: uma amostra por carga
  try {
    const page = await abrir(app)
    const alvos = ['abertura-titulo', 'abertura-secundario', 'abertura-estado', 'abertura-dica'] // o botão ENTRAR fixo saiu: o card inteiro não é texto; a nova dica "Clique no card" é o texto a medir
    const piores: Record<string, number> = {}
    for (let amostra = 0; amostra < 2; amostra++) {
      for (const id of alvos) {
        await page.reload()
        await page.waitForLoadState('domcontentloaded')
        await expect(page.getByTestId('abertura-secundario')).toBeVisible({ timeout: 10_000 })
        await page.waitForTimeout(1200 + amostra * 700) // instantes diferentes do véu animado (a recepção não sai sozinha)
        const r = await page.getByTestId(id).evaluate((el) => {
          // retângulo dos GLIFOS (não do botão/caixa): o fundo que importa é o que fica atrás das letras
          const rg = document.createRange(); rg.selectNodeContents(el)
          const box = rg.getBoundingClientRect()
          return { x: box.x, y: box.y, w: box.width, h: box.height, cor: getComputedStyle(el).color }
        })
        // oculta o texto (mantém o fundo) e fotografa a área onde ele estaria
        await page.getByTestId(id).evaluate((el) => { const alvo = [el as HTMLElement, ...(el.querySelectorAll('*') as unknown as HTMLElement[])]; for (const e of alvo) { e.style.setProperty('color', 'transparent', 'important'); e.style.setProperty('text-shadow', 'none', 'important'); e.style.setProperty('-webkit-text-fill-color', 'transparent', 'important') } })
        const png = (await page.screenshot({ clip: { x: r.x, y: r.y, width: Math.max(r.w, 1), height: Math.max(r.h, 1) } })).toString('base64')
        const lumBg = await page.evaluate(async (b64) => {
          const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
          const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
          const g = c.getContext('2d')!; g.drawImage(img, 0, 0)
          const d = g.getImageData(0, 0, img.width, img.height).data
          const lin = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
          const ls: number[] = []
          for (let i = 0; i < d.length; i += 4) ls.push(0.2126 * lin(d[i]!) + 0.7152 * lin(d[i + 1]!) + 0.0722 * lin(d[i + 2]!))
          ls.sort((a, b) => a - b)
          return ls[Math.min(ls.length - 1, Math.floor(ls.length * 0.99))]!
        }, png)
        const m = /rgba?\((\d+), (\d+), (\d+)/.exec(r.cor)!
        const lin = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
        const lumTexto = 0.2126 * lin(+m[1]!) + 0.7152 * lin(+m[2]!) + 0.0722 * lin(+m[3]!)
        piores[id] = Math.min(piores[id] ?? 99, (lumTexto + 0.05) / (lumBg + 0.05))
      }
    }
    console.log('CONTRASTE ' + JSON.stringify(Object.fromEntries(Object.entries(piores).map(([k, v]) => [k, Math.round(v * 100) / 100]))))
    if (SAIDA) { mkdirSync(SAIDA, { recursive: true }); writeFileSync(path.join(SAIDA, 'contraste-recepcao.json'), JSON.stringify(piores, null, 2)) }
    for (const [id, v] of Object.entries(piores)) expect(v, `contraste de ${id}`).toBeGreaterThanOrEqual(4.5)
  } finally { await app.close() }
})
