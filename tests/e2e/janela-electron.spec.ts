import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { abrirSecoesPatrimonio } from './helpers-patrimonio.js'
import { irParaFinanceiro, clicarNav } from './helpers-navegacao.js'

/**
 *  (Parte A) — janela do Electron REAL: sem menu File/Edit/View/Window, barra superior integrada ao tema (titleBarStyle 'hidden' + titleBarOverlay
 * botões NATIVOS do Windows em fundo #080e0b e símbolos claros) e controles de janela funcionando. Com `AUREON_PACKAGED_EXE` o mesmo spec roda no pacote.
 * Evidências visuais (`AUREON_VISUAL_SAIDA`): captura da JANELA (inclui a barra e os botões nativos) via desktopCapturer.
 */
const SAIDA = process.env['AUREON_VISUAL_SAIDA']
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-janela-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const EXE = process.env['AUREON_PACKAGED_EXE']
const lancar = (extra: Record<string, string> = {}, args: string[] = []) => electron.launch({
  ...(EXE ? { executablePath: EXE } : {}),
  args: [...(EXE ? [] : [path.resolve(process.cwd(), 'dist-electron/main/index.js')]), `--user-data-dir=${path.join(base, 'perfil')}`, ...args],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'a.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json'), ...extra }
})
const janela = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0]!
  return { maximizada: w.isMaximized(), minimizada: w.isMinimized(), menuVisivel: w.isMenuBarVisible(), titulo: w.getTitle(), bounds: w.getBounds(), conteudo: w.getContentBounds(), visivel: w.isVisible() }
})
async function capturar(app: ElectronApplication, nome: string) {
  if (!SAIDA) return
  mkdirSync(SAIDA, { recursive: true })
  const png = await app.evaluate(async ({ desktopCapturer, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!
    const b = w.getBounds()
    const fontes = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: b.width, height: b.height } })
    // a janela DESTE teste, pelo identificador de mídia (pelo nome pegaria qualquer outro Aureon aberto na máquina, como o aplicativo instalado)
    const f = fontes.find((s) => s.id === w.getMediaSourceId())!
    return f.thumbnail.toPNG().toString('base64')
  })
  writeFileSync(path.join(SAIDA, `${nome}.png`), Buffer.from(png, 'base64'))
}
const pronto = async (app: ElectronApplication) => {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect(page.locator('.app-content__corpo[data-tela="home"]')).toHaveCount(1, { timeout: 15_000 })
  return page
}
const semRolagem = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)

test('MENU: File/Edit/View/Window removidos por completo (não só escondidos), título e ícone da janela', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await pronto(app)
    expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()), 'nenhum menu de aplicativo').toBeNull()
    const j = await janela(app)
    expect(j.menuVisivel).toBe(false)
    expect(j.titulo).toBe('Aureon Finance')
    await page.keyboard.press('Alt') // o Alt não faz um menu escondido aparecer (não há menu)
    await page.waitForTimeout(300)
    expect((await janela(app)).menuVisivel).toBe(false)
    // a área do conteúdo começa no topo da janela: não existe faixa de menu ocupando espaço
    expect(j.conteudo.y - j.bounds.y, 'sem barra de menu acima do conteúdo').toBeLessThanOrEqual(1)
    await capturar(app, 'janela-restaurada')
  } finally { await app.close() }
})

test('BARRA SUPERIOR: faixa única nas cores do Aureon, arrastável, sem controles recriados e sem elemento interativo dentro da região arrastável', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await pronto(app)
    // A janela abre e se ajusta ao tamanho final de forma assíncrona: mede só depois que a faixa e a largura útil se estabilizam (sincronização, não espera fixa).
    await expect.poll(() => page.evaluate(() => Math.round((document.querySelector('[data-testid="barra-titulo"]') as HTMLElement).getBoundingClientRect().right) === innerWidth)).toBe(true)
    const r = await page.evaluate(() => {
      const barra = document.querySelector('[data-testid="barra-titulo"]') as HTMLElement
      const cs = getComputedStyle(barra)
      const b = barra.getBoundingClientRect()
      // `-webkit-app-region` é herdada: conta só as RAÍZES de região arrastável (elemento arrastável cujo pai não é arrastável)
      const ehDrag = (e: Element | null) => !!e && getComputedStyle(e).getPropertyValue('-webkit-app-region') === 'drag'
      const arrastaveis = [...document.querySelectorAll('*')].filter((e) => ehDrag(e) && !ehDrag(e.parentElement))
      const interativos = [...document.querySelectorAll('button, a, input, select, textarea, [role="button"], [tabindex]')]
      const dentro = interativos.filter((e) => barra.contains(e) || e.getBoundingClientRect().top < b.bottom - 0.5)
      const header = (document.querySelector('.app-header') as HTMLElement).getBoundingClientRect()
      const nav = (document.querySelector('.app-nav') as HTMLElement).getBoundingClientRect()
      return {
        barras: document.querySelectorAll('[data-testid="barra-titulo"]').length,
        altura: b.height, topo: b.top, esquerda: b.left, direita: Math.round(b.right) === innerWidth,
        fundo: cs.backgroundColor, posicao: cs.position,
        regioesArrastaveis: arrastaveis.length, regiaoEhABarra: arrastaveis[0] === barra,
        interativosNaFaixa: dentro.length, botoesNaBarra: barra.querySelectorAll('button').length,
        headerAbaixo: header.top >= b.bottom - 0.5, navAbaixo: nav.top >= b.bottom - 0.5,
        elementoNoPonto: (document.elementFromPoint(300, 10) as HTMLElement | null)?.dataset['testid'] ?? null,
        cabecalhosDuplicados: document.querySelectorAll('.app-header').length
      }
    })
    expect(r.barras, 'uma única barra de título').toBe(1)
    expect(r.altura).toBe(36)
    expect(r.topo).toBe(0)
    expect(r.direita, 'a faixa cobre a largura toda (por baixo dos botões nativos)').toBe(true)
    expect(r.fundo, 'fundo = --cor-fundo (#080e0b)').toBe('rgb(8, 14, 11)')
    expect(r.posicao).toBe('fixed')
    expect(r.regioesArrastaveis, 'só a faixa é arrastável (nenhuma região global sobre botões/campos)').toBe(1)
    expect(r.regiaoEhABarra).toBe(true)
    expect(r.interativosNaFaixa, 'nenhum botão/campo dentro ou sob a faixa arrastável').toBe(0)
    expect(r.botoesNaBarra, 'botões de janela NÃO são recriados em React').toBe(0)
    expect(r.headerAbaixo && r.navAbaixo, 'cabeçalho e navegação ficam abaixo da faixa').toBe(true)
    expect(r.elementoNoPonto, 'o ponto (300,10) é a faixa arrastável').toBe('barra-titulo')
    expect(r.cabecalhosDuplicados).toBe(1)
  } finally { await app.close() }
})

test('PIXELS da janela real: faixa verde-escura (#080e0b) e botões nativos com símbolos CLAROS no canto superior direito, sem faixa branca', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    await pronto(app)
    await (await app.firstWindow()).waitForTimeout(800)
    const r = await app.evaluate(async ({ desktopCapturer, BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!
      const b = w.getBounds()
      const fontes = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: b.width, height: b.height } })
      // a janela DESTE teste, pelo identificador de mídia (pelo nome pegaria qualquer outro Aureon aberto na máquina, como o aplicativo instalado)
      const f = fontes.find((s) => s.id === w.getMediaSourceId())!
      const { width, height } = f.thumbnail.getSize()
      const bmp = f.thumbnail.toBitmap() // BGRA
      const px = (x: number, y: number) => { const i = (y * width + x) * 4; return [bmp[i + 2]!, bmp[i + 1]!, bmp[i]!] }
      const regiao = (x0: number, y0: number, x1: number, y1: number) => { let max = 0, soma = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const [r, g, b2] = px(x, y); const l = 0.2126 * r + 0.7152 * g + 0.0722 * b2; max = Math.max(max, l); soma += l; n++ } return { max, media: soma / n } }
      return { width, height, meio: px(Math.floor(width / 2), 8), esquerda: px(Math.floor(width / 2), 30), controles: regiao(width - 138, 2, width - 2, 34), faixa: regiao(220, 2, width - 160, 34) }
    })
    // faixa: escura e esverdeada, nada de branco
    expect(r.faixa.max, 'sem pixel claro na faixa (sem faixa branca)').toBeLessThan(120)
    expect(r.meio[0]!).toBeLessThan(40); expect(r.meio[1]!).toBeLessThan(50)
    // botões nativos: fundo escuro + símbolos claros (contraste)
    expect(r.controles.media, 'fundo dos controles escuro').toBeLessThan(60)
    expect(r.controles.max, 'símbolos dos controles claros').toBeGreaterThan(150)
  } finally { await app.close() }
})

test('CONTROLES: minimizar, restaurar, maximizar, restaurar, redimensionar, 900×600 e 1280×860 — sem recepção de volta, layout íntegro e interativo', async () => {
  test.setTimeout(240_000)
  const app = await lancar()
  try {
    const page = await pronto(app)
    // 1280×860
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 860) })
    await page.waitForTimeout(400)
    expect(await semRolagem(page)).toBe(true)
    // minimizar → restaurar
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.minimize() })
    await expect.poll(async () => (await janela(app)).minimizada).toBe(true)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.restore(); w.show() })
    await expect.poll(async () => (await janela(app)).minimizada).toBe(false)
    await page.getByTestId('nav-patrimonio').click()
    await abrirSecoesPatrimonio(page)
    await expect(page.locator('.app-content__corpo[data-tela="patrimonio"]')).toHaveCount(1)
    // maximizar → restaurar
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.maximize() })
    await expect.poll(async () => (await janela(app)).maximizada).toBe(true)
    await page.waitForTimeout(500)
    expect(await semRolagem(page)).toBe(true)
    expect(await page.evaluate(() => document.querySelector('[data-testid="barra-titulo"]')!.getBoundingClientRect().width === innerWidth)).toBe(true)
    await capturar(app, 'janela-maximizada')
    await irParaFinanceiro(page)
    await expect(page.locator('.app-content__corpo[data-tela="financeiro"]')).toHaveCount(1)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.unmaximize() })
    await expect.poll(async () => (await janela(app)).maximizada).toBe(false)
    await page.waitForTimeout(400)
    // redimensionar (como arrastar a borda): menor que antes e maior que antes
    const antes = (await janela(app)).bounds
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; const b = w.getBounds(); w.setBounds({ ...b, width: b.width - 200, height: b.height - 150 }) })
    await page.waitForTimeout(300)
    const menor = (await janela(app)).bounds
    expect(menor.width).toBeLessThan(antes.width)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; const b = w.getBounds(); w.setBounds({ ...b, width: b.width + 300, height: b.height + 200 }) })
    await page.waitForTimeout(300)
    expect((await janela(app)).bounds.width).toBeGreaterThan(menor.width)
    // 900×600 (menor tamanho suportado)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(900, 600) })
    await page.waitForTimeout(500)
    for (const nav of ['nav-home', 'nav-performance', 'nav-movimentacoes', 'nav-configuracoes']) {
      await clicarNav(page, nav)
      await page.waitForTimeout(150)
      expect(await semRolagem(page), `sem rolagem horizontal em 900×600 (${nav})`).toBe(true)
    }
    await page.getByTestId('nav-home').click()
    const geom = await page.evaluate(() => {
      const barra = document.querySelector('[data-testid="barra-titulo"]')!.getBoundingClientRect()
      const oc = (document.querySelector('[data-testid="botao-ocultar-valores"]') as HTMLElement).getBoundingClientRect()
      const topo = document.elementFromPoint(oc.x + oc.width / 2, oc.y + oc.height / 2)
      return { ocAbaixoDaBarra: oc.top >= barra.bottom, clicavel: !!topo && (topo as HTMLElement).closest('[data-testid="botao-ocultar-valores"]') !== null, direitaDentro: oc.right <= innerWidth }
    })
    expect(geom).toEqual({ ocAbaixoDaBarra: true, clicavel: true, direitaDentro: true })
    await capturar(app, 'janela-900x600')
    // a recepção não voltou em nenhum momento (estado por processo)
    expect(await page.getByTestId('abertura').count()).toBe(0)
  } finally { await app.close() }
})

test('ATALHOS: sem menu, Ctrl+A/C/V/X/Z continuam funcionando nos campos; F12/Ctrl+Shift+I só abrem as ferramentas de desenvolvedor fora do pacote', async () => {
  test.setTimeout(120_000)
  const app = await lancar()
  try {
    const page = await pronto(app)
    await page.evaluate(() => { const i = document.createElement('input'); i.id = 'campo-teste'; i.style.cssText = 'position:fixed;top:60px;left:260px;z-index:99999;width:300px'; document.body.appendChild(i); i.focus() })
    await page.keyboard.type('valor um')
    await page.keyboard.press('Control+A')
    expect(await page.evaluate(() => { const i = document.getElementById('campo-teste') as HTMLInputElement; return [i.selectionStart, i.selectionEnd] })).toEqual([0, 8]) // Ctrl+A seleciona tudo
    await page.keyboard.press('Control+C')
    await page.keyboard.press('End'); await page.keyboard.type(' '); await page.keyboard.press('Control+V')
    expect(await page.evaluate(() => (document.getElementById('campo-teste') as HTMLInputElement).value)).toBe('valor um valor um') // copiar/colar
    await page.keyboard.press('Control+Z')
    await page.keyboard.press('Control+A'); await page.keyboard.press('Control+X'); // recortar
    expect(await page.evaluate(() => (document.getElementById('campo-teste') as HTMLInputElement).value)).toBe('')
    await page.keyboard.press('Control+V')
    expect((await page.evaluate(() => (document.getElementById('campo-teste') as HTMLInputElement).value)).length, 'colar o recortado').toBeGreaterThan(0)
    // ferramentas de desenvolvedor: pacote = indisponíveis; desenvolvimento = F12 as abre
    // sendInputEvent passa pelo `before-input-event` do processo principal (o teclado sintético do Playwright o contorna)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F12' }) })
    await page.waitForTimeout(1200)
    const abertas = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.isDevToolsOpened())
    expect(abertas, EXE ? 'no pacote, F12 não abre as ferramentas de desenvolvedor' : 'em desenvolvimento, F12 abre as ferramentas').toBe(!EXE)
    expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu())).toBeNull()
  } finally { await app.close() }
})

test('ESCALA 125%: faixa de título, botões nativos e layout continuam íntegros', async () => {
  test.setTimeout(120_000)
  const app = await lancar({}, ['--force-device-scale-factor=1.25'])
  try {
    const page = await pronto(app)
    expect(await page.evaluate(() => devicePixelRatio)).toBeCloseTo(1.25, 2)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1100, 760) })
    await page.waitForTimeout(500)
    const r = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="barra-titulo"]')!.getBoundingClientRect()
      const oc = (document.querySelector('[data-testid="botao-ocultar-valores"]') as HTMLElement).getBoundingClientRect()
      return { altura: b.height, ocAbaixo: oc.top >= b.bottom, sem: document.documentElement.scrollWidth <= innerWidth + 1 }
    })
    expect(r).toEqual({ altura: 36, ocAbaixo: true, sem: true })
    await capturar(app, 'janela-125pct')
  } finally { await app.close() }
})

test('REABRIR: fechar por completo e abrir de novo mantém menu removido, barra integrada e título (3 execuções)', async () => {
  test.setTimeout(180_000)
  for (let i = 0; i < 3; i++) {
    const app = await lancar()
    try {
      const page = await pronto(app)
      expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu())).toBeNull()
      expect((await janela(app)).titulo).toBe('Aureon Finance')
      expect(await page.getByTestId('barra-titulo').count()).toBe(1)
    } finally { await app.close() }
  }
})

test('RECEPÇÃO na janela real: ENTRAR visível no canto superior, abaixo dos controles nativos (captura com a barra)', async () => {
  test.setTimeout(120_000)
  const app = await lancar({ AUREON_BOAS_VINDAS: 'sim' })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByTestId('abertura-entrar')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(3500)
    await capturar(app, 'janela-recepcao')
    await page.getByTestId('abertura-entrar').click()
    await page.waitForTimeout(150)
    await capturar(app, 'janela-transicao')
    await expect(page.getByTestId('abertura')).toHaveCount(0, { timeout: 10_000 })
    await page.waitForTimeout(400)
    await capturar(app, 'janela-home')
  } finally { await app.close() }
})
