import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { abrirGavetaCompetencia, abrirSecoesPatrimonio, fecharGavetaPatrimonio, irParaPatrimonio } from './helpers-patrimonio.js'
import { irParaFinanceiro, clicarNav } from './helpers-navegacao.js'

/**
 * As animações de texto do Aureon no Electron REAL: CountUp (indicadores), GradientText (títulos) e
 * BlurText (saudação da Home). Prova: o texto do DOM é SEMPRE o valor final exato durante toda a contagem; a contagem anima uma vez e não
 * reinicia ao re-renderizar; o ::before não entra na árvore de acessibilidade; movimento reduzido = tudo estático; uma animação por elemento;
 * cores só dos tokens; custo de quadros/CPU com e sem animações (movimento reduzido como "sem"). Dados 100% sintéticos.
 */
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-anim-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const lancar = (sub = 'a') => electron.launch({
  args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil-' + sub)}`],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', sub + '.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local') }
})
async function importar(page: Page) {
  const conta = path.join(base, 'extrato.xlsx'), ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(conta, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))
  writeFileSync(ativos, construirAtivosSintetico())
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles([conta, ativos])
  await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(2)
}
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

test('CountUp: só o valor final exato, desde o primeiro quadro; nenhum número intermediário é desenhado', async () => {
  test.setTimeout(240_000)
  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    await importar(page)

    // Observa o elemento DESDE a montagem: amostra o texto real e o valor intermediário a cada quadro.
    await page.getByTestId('nav-home').click()
    await page.evaluate(() => {
      const w = window as unknown as { __amostras: { texto: string; inner: string; contagem: string | null; fase: string | null }[] }
      w.__amostras = []
      const tick = () => {
        const el = document.querySelector('[data-testid="financeiro-entradas"]')
        if (el) {
          const vc = el.querySelector('.valor-contagem')
          w.__amostras.push({ texto: (el.textContent ?? '').trim(), inner: ((el as HTMLElement).innerText ?? '').trim(), contagem: vc?.getAttribute('data-contagem') ?? null, fase: vc?.getAttribute('data-fase') ?? null })
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-entradas')).toBeVisible()
    await page.waitForTimeout(2600)
    const amostras = await page.evaluate(() => (window as unknown as { __amostras: { texto: string; inner: string; contagem: string | null; fase: string | null }[] }).__amostras)
    expect(amostras.length).toBeGreaterThan(30)
    // 1) o texto REAL é o valor final exato em TODAS as amostras (nunca um intermediário, nunca zero)
    expect(new Set(amostras.map((a) => a.texto))).toEqual(new Set(['R$ 1.200,00']))
    // ...e também em innerText (o que o usuário seleciona/copia) e na árvore de acessibilidade: o valor final está presente desde o 1º quadro
    expect(new Set(amostras.map((a) => a.inner))).toEqual(new Set(['R$ 1.200,00']))
    // 2) nenhum número intermediário, em quadro nenhum (notebook de teste, 16/12: um parcial parecia o total)
    expect(amostras.filter((a) => a.contagem !== null)).toEqual([])
    expect(new Set(amostras.map((a) => a.fase))).toEqual(new Set(['pronto']))
    // 3) terminou: fase pronto, sem data-contagem residual, e o valor exibido é o exato
    const fim = await page.getByTestId('financeiro-entradas').evaluate((e) => ({ fase: e.querySelector('.valor-contagem')?.getAttribute('data-fase'), residual: e.querySelector('.valor-contagem')?.hasAttribute('data-contagem'), texto: e.textContent }))
    expect(fim).toEqual({ fase: 'pronto', residual: false, texto: 'R$ 1.200,00' })
    expect(await page.getByTestId('financeiro-saidas').textContent()).toBe('R$ 50,00')
    expect(await page.getByTestId('financeiro-resultado').textContent()).toBe('R$ 1.150,00') // centavos e subtração exatas

    // 4) leitor de tela: nenhum aria-live foi criado
    expect(await page.locator('.valor-contagem[aria-live], [aria-live] .valor-contagem').count()).toBe(0)

    // 5) re-render (modo privacidade liga/desliga) NÃO reinicia a contagem
    await page.getByTestId('botao-privacidade').or(page.getByRole('button', { name: /Ocultar valores|Mostrar valores/ })).first().click()
    await expect(page.getByTestId('financeiro-entradas')).not.toContainText('1.200') // mascarado: nunca vaza
    await page.getByRole('button', { name: /Mostrar valores/ }).click()
    const aposReexibir = await page.getByTestId('financeiro-entradas').evaluate((e) => ({ fase: e.querySelector('.valor-contagem')?.getAttribute('data-fase'), texto: e.textContent }))
    expect(aposReexibir).toEqual({ fase: 'pronto', texto: 'R$ 1.200,00' })
  } finally { await app.close() }
})

test('BlurText na saudação e cabeçalho com emblema 3D, marca estática e títulos em gradiente', async () => {
  test.setTimeout(180_000)
  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    await importar(page)
    await page.getByTestId('nav-pendencias').click()

    // Home: a saudação entra desfocada e termina nítida; o texto acessível é o da manchete.
    await page.evaluate(() => {
      const w = window as unknown as { __blur: boolean }
      w.__blur = false
      const tick = () => { document.querySelectorAll('[data-testid="home-manchete"] span').forEach((s) => { if (getComputedStyle(s as HTMLElement).filter.includes('blur')) w.__blur = true }); requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    })
    await page.getByTestId('nav-home').click()
    const manchete = page.getByTestId('home-manchete')
    await expect(manchete).toContainText('Visão')
    await page.waitForTimeout(2200)
    expect(await page.evaluate(() => (window as unknown as { __blur: boolean }).__blur), 'houve desfoque na entrada').toBe(true)
    const nitido = await manchete.evaluate((p) => Array.from(p.querySelectorAll('span')).every((s) => { const c = getComputedStyle(s as HTMLElement); return !c.filter.includes('blur(') || /blur\(0(px)?\)/.test(c.filter) }))
    expect(nitido, 'ao final nenhuma palavra fica desfocada').toBe(true)
    const textoAcessivel = await manchete.evaluate((p) => (p.textContent ?? '').trim()) // a frase inteira fica no DOM, em texto
    expect(textoAcessivel).toMatch(/^Visão /)
    expect(await manchete.evaluate((p) => p.querySelectorAll('.blur-text__item').length), 'uma unidade animada por palavra').toBeGreaterThan(2)
    expect(await manchete.evaluate((p) => p.querySelector('.gradient-text'))).toBeNull() // uma animação por elemento

    const marca = page.locator('.app-nav__marca .app-title')
    await expect(marca).toHaveText(/AUREON\s*FINANCE/)
    expect(await marca.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
    await expect(page.locator('.app-nav__placa')).toHaveCSS('animation-duration', '15s')
    const tokens = await page.evaluate(() => { const s = getComputedStyle(document.documentElement); return { texto: s.getPropertyValue('--cor-texto-principal').trim(), forte: s.getPropertyValue('--cor-marca-forte').trim() } })

    // O texto interno assenta em 800 ms, enquanto o GradientText permanece no h1.
    for (const [id, rotulo] of [['financeiro', 'Despesas'], ['patrimonio', 'Patrimônio'], ['performance', 'Patrimônio'], ['configuracoes', 'Configurações']] as const) {
      await clicarNav(page, `nav-${id}`)
      await expect(page.locator('.app-header h1')).toHaveText(rotulo)
      expect(await page.locator('.app-header h1 .gradient-text').count()).toBe(1)
      await expect(page.locator('.app-header__titulo-texto')).toHaveCSS('animation-duration', '0.8s')
    }
    // Contraste do título com gradiente: ambos os extremos (texto e marca forte) passam de 3:1 (texto grande) sobre o fundo.
    const lum = (hex: string) => { const n = parseInt(hex.slice(1), 16); const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }; return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255) }
    const fundo = lum('#080e0b')
    for (const hex of [tokens.texto, tokens.forte]) expect((lum(hex) + 0.05) / (fundo + 0.05)).toBeGreaterThan(7)
  } finally { await app.close() }
})

test('Movimento reduzido: nenhuma animação de texto — valores finais, saudação nítida e marca/títulos estáticos', async () => {
  test.setTimeout(180_000)
  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 1280, height: 860 })
    await importar(page)
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-entradas')).toBeVisible()
    const e = await page.getByTestId('financeiro-entradas').evaluate((el) => ({ fase: el.querySelector('.valor-contagem')?.getAttribute('data-fase'), contagem: el.querySelector('.valor-contagem')?.hasAttribute('data-contagem'), texto: el.textContent }))
    expect(e).toEqual({ fase: 'pronto', contagem: false, texto: 'R$ 1.200,00' }) // já nasce no valor final, sem contagem
    await page.getByTestId('nav-home').click()
    await page.waitForTimeout(400)
    const filtros = await page.getByTestId('home-manchete').evaluate((p) => Array.from(p.querySelectorAll('span')).map((s) => getComputedStyle(s as HTMLElement).filter).filter((f) => f.includes('blur(') && !/blur\(0(px)?\)/.test(f)))
    expect(filtros, 'saudação sem desfoque com movimento reduzido').toEqual([])
  } finally { await app.close() }
})

test('Desempenho: custo de quadros e CPU com as animações vs. movimento reduzido (sem animações de texto)', async () => {
  test.setTimeout(240_000)
  const saida = process.env['AUREON_VISUAL_SAIDA']
  const medir = async (reduzido: boolean) => {
    const app = await lancar(reduzido ? 'r' : 'n')
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      if (reduzido) await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.setViewportSize({ width: 1280, height: 860 })
      await importar(page)
      const r: Record<string, unknown> = {}
      for (const tela of ['home', 'financeiro'] as const) {
        await clicarNav(page, `nav-${tela}`)
        const f = await quadros(page) // inclui a janela das animações de entrada
        await page.waitForTimeout(2500)
        const parado = await quadros(page) // depois que tudo assentou
        r[tela] = { entrada: f, assentado: parado, cpu: await cpu(app, 3000) }
      }
      return r
    } finally { await app.close() }
  }
  const com = await medir(false)
  const sem = await medir(true)
  if (saida) { mkdirSync(saida, { recursive: true }); writeFileSync(path.join(saida, 'desempenho-animacoes.json'), JSON.stringify({ comAnimacoes: com, movimentoReduzido: sem }, null, 2)) }
  for (const tela of ['home', 'financeiro']) {
    const c = (com[tela] as { entrada: { p95: number }; assentado: { p95: number; medio: number } })
    expect(c.entrada.p95, `${tela}: p95 durante a entrada`).toBeLessThan(34)
    expect(c.assentado.p95, `${tela}: p95 assentado`).toBeLessThan(34)
  }
})

test('CountUp no Patrimônio: moeda, parte inteira e centavos são exatos em todos os quadros; nada intermediário', async () => {
  test.setTimeout(240_000)
  const app = await lancar('p')
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    await importar(page)
    await irParaPatrimonio(page)
    await abrirGavetaCompetencia(page)
    const cartao = page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').first()
    await cartao.getByLabel('Ano do documento').selectOption('2026')
    await cartao.getByLabel('Mês do documento').selectOption('3')
    await page.evaluate(() => {
      const w = window as unknown as { __pat: string[]; __patInter: string[] }
      w.__pat = []; w.__patInter = []
      const tick = () => {
        const el = document.querySelector('[data-testid="resumo-carteira-patrimonio-total-valor"]')
        if (el) { w.__pat.push((el.textContent ?? '').replace(/\s+/g, ' ').trim()); const c = el.querySelector('.valor-contagem')?.getAttribute('data-contagem'); if (c) w.__patInter.push(c) }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await cartao.getByRole('button', { name: 'Confirmar mês' }).click()
    await fecharGavetaPatrimonio(page)
    await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(2600)
    const { pat, inter } = await page.evaluate(() => { const w = window as unknown as { __pat: string[]; __patInter: string[] }; return { pat: w.__pat, inter: w.__patInter } })
    expect(pat.length).toBeGreaterThan(20)
    expect(new Set(pat), 'texto do total é o mesmo (exato) em todos os quadros').toEqual(new Set(['R$ 31.864,84']))
    expect(inter, 'nenhum número intermediário').toEqual([])
  } finally { await app.close() }
})

test('CountUp e acessibilidade: o valor final está na árvore de acessibilidade desde a montagem', async () => {
  test.setTimeout(180_000)
  const app = await lancar('a11y')
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    await importar(page)
    await irParaFinanceiro(page)
    const alvo = page.getByTestId('financeiro-entradas')
    await expect(alvo).toBeVisible()
    // logo após montar: a árvore de acessibilidade já traz o valor final exato
    const snapshot = await alvo.ariaSnapshot()
    expect(snapshot).toContain('R$ 1.200,00')
    expect(snapshot).not.toMatch(/R\$ 0,00/)
    expect(await alvo.evaluate((e) => e.querySelector('.valor-contagem')?.getAttribute('data-fase'))).toBe('pronto')
  } finally { await app.close() }
})
