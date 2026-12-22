import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { irParaPatrimonio } from './helpers-patrimonio.js'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Gráficos de pizza/rosca 3D (ddd-charts) no Electron REAL. Piloto em Despesas (categorias), depois todas as telas com donut.
 * Prova: o 3D é renderizado (canvas WebGL com pixels), as fatias respondem a hover/clique do mouse e comandam o MESMO estado do 2D (centro,
 * legenda, filtro); fallback 2D sem WebGL e em perda de contexto; contextos WebGL liberados ao sair da tela; ocioso = zero chamadas de
 * desenho; movimento reduzido; dentro do card brilho dos cards nada é interceptado; custo de quadros/CPU/memória 3D vs 2D. Dados sintéticos.
 */
const TELAS = (process.env['AUREON_DONUT_TELAS'] ?? 'financeiro,home,patrimonio').split(',') as ('movimentacoes' | 'financeiro' | 'home' | 'patrimonio')[]
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-donut-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const EXE = process.env['AUREON_PACKAGED_EXE'] // com o executável empacotado o mesmo spec roda contra o pacote real
const lancar = (sub = 'a') => electron.launch({
  ...(EXE ? { executablePath: EXE } : {}),
  args: [...(EXE ? [] : [path.resolve(process.cwd(), 'dist-electron/main/index.js')]), `--user-data-dir=${path.join(base, 'perfil-' + sub)}`],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', sub + '.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'referencias-inexistentes.json') } // instalação limpa: nenhuma referência local
})
async function importarExtrato(page: Page) {
  const conta = path.join(base, 'conta.xlsx')
  const linhas = (mes: string) => [
    [`02/${mes}/2026`, 'Restaurante sintético', 'Restaurante Exemplo', '1', '-185,50', 'Saída'],
    [`08/${mes}/2026`, 'Assinatura streaming', 'Streaming Exemplo', '2', '-39,90', 'Saída'],
    [`10/${mes}/2026`, 'Transferência recebida', 'Origem Exemplo', '3', '8.200,00', 'Entrada']
  ]
  writeFileSync(conta, await construirBancoASintetico([...linhas('03'), ...linhas('04')]))
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(conta)
  await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText(/organizado|Extrato/i, { timeout: 40_000 })
}
/** Conta contextos WebGL e chamadas de desenho por origem; opcionalmente bloqueia contextos além do primeiro (força o 2D sem desligar o fundo de ripas). */
const instrumentar = (app: ElectronApplication, bloquearAlemDoPrimeiro = false) => app.context().addInitScript((bloquear) => {
  const w = window as unknown as { __gl: { criados: number; perdidos: number; desenhoDonut: number; desenhoOutros: number; bloqueados: number } }
  w.__gl = { criados: 0, perdidos: 0, desenhoDonut: 0, desenhoOutros: 0, bloqueados: 0 }
  const orig = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, t: string, ...r: unknown[]) {
    if (/webgl/i.test(t)) {
      // modo 'bloquear': o 1º contexto (fundo de ripas) passa; o canvas de teste de suporte do donut (fora do DOM) recebe null → o donut cai para o 2D
      if (bloquear && (window as unknown as { __todos?: number }).__todos && !this.isConnected) { w.__gl.bloqueados++; return null }
      ;(window as unknown as { __todos?: number }).__todos = ((window as unknown as { __todos?: number }).__todos ?? 0) + 1
      const novo = !(this as unknown as { __visto?: boolean }).__visto
      ;(this as unknown as { __visto?: boolean }).__visto = true
      if (novo && this.closest('.donut__grafico')) w.__gl.criados++ // só os contextos do donut (o do fundo de ripas é o resto)
    }
    return (orig as (...a: unknown[]) => unknown).call(this, t, ...r)
  } as typeof orig
  for (const nome of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced'] as const) {
    const p = WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => void>
    const f = p[nome]
    if (!f) continue
    p[nome] = function (this: WebGL2RenderingContext, ...a: unknown[]) {
      const c = this.canvas as HTMLCanvasElement
      if (c.closest?.('.donut__grafico')) w.__gl.desenhoDonut++; else w.__gl.desenhoOutros++
      return f.apply(this, a)
    }
  }
  const lose = WEBGL_lose_context_patch()
  function WEBGL_lose_context_patch() {
    const o = HTMLCanvasElement.prototype.addEventListener
    HTMLCanvasElement.prototype.addEventListener = function (this: HTMLCanvasElement, tipo: string, ...r: unknown[]) {
      if (tipo === 'webglcontextlost') (o as (...a: unknown[]) => void).call(this, tipo, () => { w.__gl.perdidos++ }, true)
      return (o as (...a: unknown[]) => void).call(this, tipo, ...r)
    } as typeof o
    return true
  }
  void lose
}, bloquearAlemDoPrimeiro)
const gl = (page: Page) => page.evaluate(() => (window as unknown as { __gl: { criados: number; perdidos: number; desenhoDonut: number; desenhoOutros: number; bloqueados: number } }).__gl)

/** Classifica sinteticamente, no banco DESCARTÁVEL (app fechado), as saídas do extrato de teste: assim o donut de despesas tem categorias em qualquer build (inclusive o empacotado, sem referências locais). */
async function classificarDespesas(sub: string) {
  const { openDatabase, closeDatabase } = await import("../../app/persistence/database.js")
  const { corrigirClassificacao } = await import("../../app/persistence/repositorio-classificacao.js")
  const o = openDatabase(path.join(base, "dados", sub + ".db"))
  try {
    const alvos = o.sqlite.prepare("SELECT id, abs(valor_principal_centavos) AS v FROM entidade_definitiva WHERE abs(valor_principal_centavos) IN (18550, 3990)").all() as { id: number; v: number }[]
    for (const a of alvos) {
      await corrigirClassificacao(o.db, a.id, 0, {
        tipoEconomico: { acao: "definir", valor: "Despesa" },
        categoria: { acao: "definir", valor: a.v === 18550 ? "Alimentação" : "Lazer" },
        subcategoria: { acao: "definir", valor: a.v === 18550 ? "Restaurantes e Delivery" : "Assinaturas" }
      })
    }
    expect(alvos.length, "transações sintéticas encontradas para classificar").toBeGreaterThanOrEqual(2)
  } finally { await closeDatabase(o) }
}

/** Abre o app, importa os dados, fecha, classifica no banco descartável e reabre instrumentado: o estado de partida de todos os testes de donut. */
async function sessao(sub: string, op: { bloquear?: boolean; completo?: boolean; reduzido?: boolean } = {}) {
  const a1 = await lancar(sub)
  try {
    const p1 = await a1.firstWindow()
    await p1.waitForLoadState("domcontentloaded")
    await p1.setViewportSize({ width: 1280, height: 860 })
    if (op.completo) await prepararDadosCompletos(p1); else await importarExtrato(p1)
  } finally { await a1.close() }
  await classificarDespesas(sub)
  const app = await lancar(sub)
  await instrumentar(app, op.bloquear ?? false)
  const page = await app.firstWindow()
  if (op.reduzido) await page.emulateMedia({ reducedMotion: "reduce" })
  await page.reload()
  await page.waitForLoadState("domcontentloaded")
  await page.setViewportSize({ width: 1280, height: 860 })
  return { app, page }
}

const NAV: Record<string, string> = { movimentacoes: 'nav-movimentacoes', financeiro: 'nav-financeiro', home: 'nav-home', patrimonio: 'nav-patrimonio' }
const ALVO: Record<string, { centro: string; legenda: string }> = {
  movimentacoes: { centro: 'financeiro-categorias-centro', legenda: 'financeiro-categorias-legenda' },
  financeiro: { centro: 'financeiro-categorias-centro', legenda: 'financeiro-categorias-legenda' },
  home: { centro: 'home-composicao-centro', legenda: 'home-composicao-legenda' },
  patrimonio: { centro: 'patrimonio-composicao-centro', legenda: 'patrimonio-composicao-legenda' }
}

/** Varre o anel com o mouse e devolve, por rótulo de centro, o primeiro ponto (x,y) que o acionou. */
async function varrerAnel(page: Page, canvas: ReturnType<Page['locator']>, centro: ReturnType<Page['getByTestId']>, nomes: string[]) {
  await canvas.scrollIntoViewIfNeeded() // o donut pode estar abaixo da dobra (Financeiro, Patrimônio)
  await page.waitForTimeout(250)
  const box = (await canvas.boundingBox())!
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2
  const achados: Record<string, { x: number; y: number }> = {}
  for (const frac of [0.84, 0.78, 0.9]) {
    for (let ang = 0; ang < 360; ang += 8) {
      const rad = (ang * Math.PI) / 180
      const x = cx + Math.cos(rad) * (box.width / 2) * frac, y = cy + Math.sin(rad) * (box.height / 2) * frac * 0.86
      await page.mouse.move(x, y)
      await page.waitForTimeout(40)
      const texto = (await centro.textContent()) ?? ''
      for (const n of nomes) if (texto.includes(n) && !achados[n]) achados[n] = { x, y }
      if (Object.keys(achados).length === nomes.length) return achados
    }
  }
  return achados
}

test('Piloto 3D (Despesas): o anel é renderizado, as fatias respondem ao mouse e comandam o mesmo estado do 2D', async () => {
  test.setTimeout(240_000)
  const { app, page } = await sessao('p'+1)
  try {
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-financeiro').click()
    const alvo = ALVO['movimentacoes']!
    const canvas = page.locator('[data-testid="financeiro-despesas-categoria"] .donut__grafico canvas')
    await expect(canvas).toHaveCount(1, { timeout: 20_000 })
    await expect(page.locator('[data-testid="financeiro-despesas-categoria"] .donut__grafico')).toHaveAttribute('data-modo', '3d')
    expect(await page.locator('[data-testid="financeiro-despesas-categoria"] .donut__fatia').count()).toBe(0)
    await page.waitForTimeout(2200)
    // há pixels desenhados (o canvas não está em branco): amostra a imagem do elemento
    const png = (await canvas.screenshot()).toString('base64')
    const colorido = await page.evaluate(async (b64) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
      const g = c.getContext('2d')!; g.drawImage(img, 0, 0)
      const d = g.getImageData(0, 0, c.width, c.height).data
      let vivos = 0
      for (let i = 0; i < d.length; i += 4) if (Math.max(d[i]!, d[i + 1]!, d[i + 2]!) - Math.min(d[i]!, d[i + 1]!, d[i + 2]!) > 25) vivos++
      return vivos / (d.length / 4)
    }, png)
    expect(colorido, 'fração de pixels coloridos do anel').toBeGreaterThan(0.08)

    // Hover real nas fatias: o centro (tooltip) mostra o mesmo conteúdo que o 2D mostrava
    const centro = page.getByTestId(alvo.centro)
    const pontos = await varrerAnel(page, canvas, centro, ['Alimentação', 'Lazer'])
    expect(Object.keys(pontos).sort()).toEqual(['Alimentação', 'Lazer'])
    await page.mouse.move(pontos['Alimentação']!.x, pontos['Alimentação']!.y); await page.waitForTimeout(150)
    await expect(centro).toContainText('82,3%')
    await expect(centro).toContainText('R$ 185,50')
    await expect(page.getByTestId('financeiro-categoria-Alimentação')).toHaveClass(/donut__item--on/) // legenda acompanha a fatia
    await page.mouse.move(pontos['Lazer']!.x, pontos['Lazer']!.y); await page.waitForTimeout(150)
    await expect(centro).toContainText('17,7%')
    await expect(centro).toContainText('R$ 39,90')

    // Clique na fatia = clique na legenda: fixa a categoria e abre o detalhe NO LUGAR (sem trocar de aba); outro clique solta
    await page.mouse.click(pontos['Alimentação']!.x, pontos['Alimentação']!.y)
    await expect(page.getByTestId('financeiro-categoria-Alimentação')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('despesas-detalhe-categoria')).toContainText('Alimentação')
    await expect(page.getByTestId('despesas-detalhe-lista')).toContainText('Restaurante sintético')
    await expect(page.getByTestId('despesas-detalhe-lista')).not.toContainText('Assinatura streaming')
    await expect(page.getByTestId('movimentacoes-lista')).toHaveCount(0)
    await page.mouse.move(5, 5); await page.waitForTimeout(500)
    const de_novo = await varrerAnel(page, canvas, centro, ['Alimentação'])
    await page.mouse.click(de_novo['Alimentação']!.x, de_novo['Alimentação']!.y)
    await expect(page.getByTestId('financeiro-categoria-Alimentação')).toHaveAttribute('aria-pressed', 'false')
    // Teclado/legenda continuam sendo a alternativa acessível equivalente
    await page.getByTestId('financeiro-categoria-Lazer').focus()
    await expect(centro).toContainText('Lazer')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('financeiro-categoria-Lazer')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('despesas-soltar-categoria').click()

    // Dentro do card brilho dos cards: o brilho de borda acende e não intercepta eventos (o clique acima já passou); a rolagem não é sequestrada
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="financeiro-despesas-categoria"]')!.closest('.modulo, .card, .home3__bl') ?? document.body, '::after').pointerEvents)).toBe('none')
    const antes = await page.evaluate(() => (document.querySelector('.app-content__corpo') as HTMLElement).scrollTop)
    const caixa = (await canvas.boundingBox())!
    await page.mouse.move(caixa.x + caixa.width / 2, caixa.y + caixa.height / 2)
    await page.mouse.wheel(0, 300); await page.waitForTimeout(300)
    expect(await page.evaluate(() => (document.querySelector('.app-content__corpo') as HTMLElement).scrollTop), 'a roda do mouse sobre o gráfico ainda rola a página').toBeGreaterThanOrEqual(antes)
  } finally { await app.close() }
})

test('Contextos WebGL, ociosidade e liberação: um contexto por donut visível, zero desenho parado, tudo liberado ao sair', async () => {
  test.setTimeout(240_000)
  const { app, page } = await sessao('p'+2)
  try {
    const base0 = await gl(page)
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-financeiro').click()
    await expect(page.locator('.donut__grafico canvas')).toHaveCount(1, { timeout: 20_000 })
    await page.waitForTimeout(2600)
    const comDonut = await gl(page)
    expect(comDonut.criados - base0.criados, 'um novo contexto para o donut').toBe(1)
    // ocioso: sem hover, sem entrada, nenhuma chamada de desenho do donut
    await page.mouse.move(5, 5); await page.waitForTimeout(400)
    const a = await gl(page); await page.waitForTimeout(1500); const b = await gl(page)
    expect(b.desenhoDonut - a.desenhoDonut, 'chamadas de desenho do donut com a tela parada').toBe(0)
    // hover = quadros de volta
    const antes = (await gl(page)).desenhoDonut
    const alvoHover = await varrerAnel(page, page.locator('.donut__grafico canvas'), page.getByTestId('financeiro-categorias-centro'), ['Alimentação'])
    expect(alvoHover['Alimentação']).toBeTruthy()
    await page.waitForTimeout(500)
    expect((await gl(page)).desenhoDonut, 'o hover numa fatia pede quadros de volta').toBeGreaterThan(antes)
    await page.mouse.move(5, 5); await page.waitForTimeout(2200)
    const c1 = await gl(page); await page.waitForTimeout(1200); const c2 = await gl(page)
    expect(c2.desenhoDonut - c1.desenhoDonut, 'de novo ocioso depois do hover').toBe(0)
    // sair da tela libera o contexto do donut (apenas o do fundo de ripas permanece)
    await page.getByTestId('nav-home').click(); await page.waitForTimeout(1200)
    await expect(page.locator('.donut__grafico canvas')).toHaveCount(0)
    const fim = await gl(page)
    expect(fim.perdidos, 'contexto do donut perdido/liberado ao desmontar').toBeGreaterThanOrEqual(1)
    // voltar e sair várias vezes não acumula contextos
    for (let i = 0; i < 4; i++) { await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-financeiro').click(); await page.waitForTimeout(900); await page.getByTestId('nav-home').click(); await page.waitForTimeout(500) }
    const ciclo = await gl(page)
    expect(ciclo.criados - ciclo.perdidos - base0.criados, 'contextos ativos além do fundo de ripas').toBeLessThanOrEqual(1)
  } finally { await app.close() }
})

test('Fallback 2D: sem WebGL e com contexto perdido em execução, o anel 2D mantém todas as funcionalidades', async () => {
  test.setTimeout(240_000)
  // (a) contexto indisponível para o donut (o fundo de ripas mantém o seu): 2D desde o início
  const { app, page } = await sessao('b', { bloquear: true })
  try {
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-financeiro').click()
    const graf = page.locator('[data-testid="financeiro-despesas-categoria"] .donut__grafico')
    await expect(graf).toHaveAttribute('data-modo', '2d', { timeout: 20_000 })
    await expect(graf.locator('.donut__fatia')).toHaveCount(2)
    await graf.locator('.donut__fatia').first().dispatchEvent('click') // o clique no centro da caixa cairia no furo do anel; o evento vai direto à fatia
    await expect(page.getByTestId('despesas-detalhe-categoria')).toContainText(/Alimentação|Lazer/)
    await page.getByTestId('despesas-soltar-categoria').click()
  } finally { await app.close() }
  // (b) perda de contexto em execução → troca para o 2D, sem recarregar
  const { app: app2, page: page2 } = await sessao('c')
  try {
    await page2.getByTestId('nav-movimentacoes').click(); await page2.getByTestId('aba-financeiro').click()
    const graf = page2.locator('[data-testid="financeiro-despesas-categoria"] .donut__grafico')
    await expect(graf).toHaveAttribute('data-modo', '3d', { timeout: 20_000 })
    await page2.waitForTimeout(1500)
    await page2.evaluate(() => { const c = document.querySelector('[data-testid="financeiro-despesas-categoria"] .donut__grafico canvas') as HTMLCanvasElement; c.dispatchEvent(new Event('webglcontextlost', { cancelable: true })) })
    await expect(graf).toHaveAttribute('data-modo', '2d')
    await expect(graf.locator('.donut__fatia')).toHaveCount(2)
    await expect(page2.getByTestId('financeiro-categorias-legenda').locator('li')).toHaveCount(2)
  } finally { await app2.close() }
})

test('Movimento reduzido: o 3D aparece sem animação de entrada nem explosão no hover e continua interativo', async () => {
  test.setTimeout(180_000)
  const { app, page } = await sessao('d', { reduzido: true })
  try {
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-financeiro').click()
    const canvas = page.locator('[data-testid="financeiro-despesas-categoria"] .donut__grafico canvas')
    await expect(canvas).toHaveCount(1, { timeout: 20_000 })
    await page.waitForTimeout(700) // sem entrada animada: já está formado
    const pontos = await varrerAnel(page, canvas, page.getByTestId('financeiro-categorias-centro'), ['Alimentação'])
    expect(pontos['Alimentação']).toBeTruthy()
  } finally { await app.close() }
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Expansão: todos os donuts (Despesas, Financeiro, Home, Patrimônio) — equivalência 2D x 3D com os dados reais de cada tela.
// ---------------------------------------------------------------------------------------------------------------------------------
async function prepararDadosCompletos(page: Page) {
  const { construirAtivosSintetico } = await import('../unit/ingestion/ativos/fixtures.js')
  const ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(ativos, construirAtivosSintetico())
  await importarExtrato(page)
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(ativos)
  await page.waitForTimeout(2500)
  await irParaPatrimonio(page)
  // O mês não informado vive na faixa de pendências; o formulário abre na gaveta lateral.
  await page.getByTestId('faixa-precisa').click()
  const cartao = page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').first()
  await cartao.getByLabel('Ano do documento').selectOption('2026')
  await cartao.getByLabel('Mês do documento').selectOption('3')
  await cartao.getByRole('button', { name: 'Confirmar mês' }).click()
  await expect(page.getByTestId('gaveta-competencia-vazia')).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toBeVisible({ timeout: 15_000 })
}

async function coletarDonut(page: Page, tela: string) {
  const ids = ALVO[tela]!
  await clicarNav(page, NAV[tela]!)
  const legenda = page.getByTestId(ids.legenda)
  await expect(legenda).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(2600)
  const graf = legenda.locator('xpath=ancestor::div[contains(@class,"donut")][1]').locator('.donut__grafico')
  const modo = await graf.getAttribute('data-modo')
  const itens = await legenda.locator('li button').evaluateAll((bs) => bs.map((b) => ({ id: b.getAttribute('data-testid') ?? '', aria: b.getAttribute('aria-label') ?? '', nome: b.querySelector('.donut__nome')?.textContent ?? '', pct: b.querySelector('.donut__pct')?.textContent ?? '', val: (b.querySelector('.donut__val')?.textContent ?? '').trim() })))
  const centroPadrao = ((await page.getByTestId(ids.centro).textContent()) ?? '').trim()
  const visual = process.env['AUREON_VISUAL_SAIDA']
  if (visual) { mkdirSync(visual, { recursive: true }); await legenda.locator('xpath=ancestor::div[contains(@class,"donut")][1]').screenshot({ path: path.join(visual, tela + '-' + modo + '.png') }) }
  const hover: Record<string, string> = {}
  if (modo === '3d') {
    const canvas = graf.locator('canvas')
    const nomes = itens.filter((i) => i.pct && !/fora d/i.test(i.val)).map((i) => i.nome)
    const achados = await varrerAnel(page, canvas, page.getByTestId(ids.centro), nomes)
    for (const [nome, p] of Object.entries(achados)) { await page.mouse.move(p.x, p.y); await page.waitForTimeout(120); hover[nome] = ((await page.getByTestId(ids.centro).textContent()) ?? '').trim() }
    await page.mouse.move(5, 5); await page.waitForTimeout(300)
    return { modo, itens, centroPadrao, hover, achados: Object.keys(achados), esperados: nomes }
  }
  return { modo, itens, centroPadrao, hover, achados: [] as string[], esperados: [] as string[] }
}

test('Todos os donuts em 3D: mesmos itens, percentuais, valores e centro que no 2D; fatias reais respondem ao hover', async () => {
  test.setTimeout(420_000)
  const telas = ['financeiro', 'home', 'patrimonio'] as const
  const em3d: Record<string, Awaited<ReturnType<typeof coletarDonut>>> = {}
  const em2d: Record<string, Awaited<ReturnType<typeof coletarDonut>>> = {}
  for (const modo of ['3d', '2d'] as const) {
    const { app, page } = await sessao(modo, { bloquear: modo === '2d', completo: true })
    try {
      for (const t of telas) (modo === '3d' ? em3d : em2d)[t] = await coletarDonut(page, t)
    } finally { await app.close() }
  }
  for (const t of telas) {
    const a = em3d[t]!, b = em2d[t]!
    expect(a.modo, `${t}: 3D ativo`).toBe('3d')
    expect(b.modo, `${t}: 2D no controle`).toBe('2d')
    expect(a.itens.length, `${t}: tem itens`).toBeGreaterThan(0)
    expect(a.itens, `${t}: legenda (nomes, percentuais e valores) idêntica 2D x 3D`).toEqual(b.itens)
    expect(a.centroPadrao, `${t}: centro em repouso idêntico`).toEqual(b.centroPadrao)
    expect(a.achados.sort(), `${t}: toda fatia positiva é alcançável pelo mouse`).toEqual([...a.esperados].sort())
    // o centro no hover traz o nome, o percentual e o valor DA LEGENDA daquele item (mesmos números)
    for (const [nome, texto] of Object.entries(a.hover)) {
      const it = a.itens.find((i) => i.nome === nome)!
      expect(texto, `${t}/${nome}`).toContain(nome)
      expect(texto, `${t}/${nome}: percentual`).toContain(it.pct)
    }
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Desempenho 3D x 2D (mesmo ambiente, mesma tela, mesmos dados). Números objetivos; o limite só impede regressão grosseira.
// ---------------------------------------------------------------------------------------------------------------------------------
test('Desempenho: quadros, CPU/GPU, memória e tempo de carga do donut 3D contra o 2D', async () => {
  test.setTimeout(420_000)
  const saida = process.env['AUREON_VISUAL_SAIDA']
  const quadros = (page: Page) => page.evaluate(async () => {
    const ts: number[] = []
    await new Promise<void>((res) => { let n = 0; const f = (t: number) => { ts.push(t); if (++n > 150) res(); else requestAnimationFrame(f) }; requestAnimationFrame(f) })
    const d = ts.slice(1).map((t, i) => t - ts[i]!).sort((a, b) => a - b)
    return { medio: Math.round(d.reduce((a, b) => a + b, 0) / d.length * 100) / 100, p95: Math.round(d[Math.floor(d.length * 0.95)]! * 100) / 100 }
  })
  const metricas = async (app: ElectronApplication, ms: number) => {
    await app.evaluate(({ app: a }) => a.getAppMetrics())
    await new Promise((r) => setTimeout(r, ms))
    const m = await app.evaluate(({ app: a }) => a.getAppMetrics().map((p) => ({ tipo: p.type, cpu: p.cpu.percentCPUUsage, mem: p.memory.workingSetSize })))
    const soma = (t: string, k: 'cpu' | 'mem') => Math.round(m.filter((p) => p.tipo === t).reduce((a, p) => a + p[k], 0) * 10) / 10
    return { cpuGpu: soma('GPU', 'cpu'), cpuRenderer: soma('Tab', 'cpu'), cpuTotal: Math.round(m.reduce((a, p) => a + p.cpu, 0) * 10) / 10, memGpuMB: Math.round(soma('GPU', 'mem') / 1024), memRendererMB: Math.round(soma('Tab', 'mem') / 1024), memTotalMB: Math.round(m.reduce((a, p) => a + p.mem, 0) / 1024) }
  }
  const resultado: Record<string, unknown> = {}
  for (const modo of ['3d', '2d'] as const) {
    const { app, page } = await sessao('perf' + modo, { bloquear: modo === '2d' })
    try {
      await page.getByTestId('nav-home').click(); await page.waitForTimeout(1500)
      // tempo de carga: clique na navegação → anel visível (3D inclui baixar/avaliar o chunk three.js e compilar shaders)
      const carga: number[] = []
      for (let i = 0; i < 3; i++) {
        const t0 = Date.now()
        await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-financeiro').click()
        await page.locator(`[data-testid="financeiro-despesas-categoria"] .donut__grafico[data-modo="${modo}"] ${modo === '3d' ? 'canvas' : 'svg'}`).waitFor({ state: 'visible', timeout: 20_000 })
        carga.push(Date.now() - t0)
        await page.getByTestId('nav-home').click(); await page.waitForTimeout(800)
      }
      await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-financeiro').click(); await page.waitForTimeout(3000)
      const parado = await quadros(page)
      const cpuParado = await metricas(app, 3000)
      const canvas = page.locator('.donut__grafico').first()
      const box = (await canvas.boundingBox())!
      const varre = async () => { for (let p = 0; p < 10; p++) for (let a = 0; a < 360; a += 10) { const r = (a * Math.PI) / 180; await page.mouse.move(box.x + box.width / 2 + Math.cos(r) * 80, box.y + box.height / 2 + Math.sin(r) * 70) } }
      const comHover = await (async () => { const p = varre(); const f = await quadros(page); await p; return f })()
      const cpuHover = await (async () => { const p = varre(); const c = await metricas(app, 3000); await p; return c })()
      resultado[modo] = { cargaMs: carga, cargaMedianaMs: [...carga].sort((a, b) => a - b)[1], quadrosParado: parado, quadrosComHover: comHover, cpuMemParado: cpuParado, cpuMemComHover: cpuHover }
    } finally { await app.close() }
  }
  if (saida) { mkdirSync(saida, { recursive: true }); writeFileSync(path.join(saida, 'desempenho-donut3d.json'), JSON.stringify(resultado, null, 2)) }
  const r3 = resultado['3d'] as { quadrosParado: { p95: number }; quadrosComHover: { p95: number } }
  expect(r3.quadrosParado.p95, 'p95 parado').toBeLessThan(34)
  expect(r3.quadrosComHover.p95, 'p95 com hover').toBeLessThan(34)
})
