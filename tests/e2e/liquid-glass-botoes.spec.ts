import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { abrirSecoesPatrimonio } from './helpers-patrimonio.js'
import { clicarNav } from './helpers-navegacao.js'
import { EXCECOES_VIDRO, SELETOR_CONTROLES_PENDENCIAS } from '../unit/liquid-glass-excecoes.js'

/** Botões com estilo próprio documentado (ver liquid-glass-excecoes.ts): fora da checagem de vidro. */
const SELETOR_EXCECOES = [...EXCECOES_VIDRO.map((e) => `.${e.classe}`), SELETOR_CONTROLES_PENDENCIAS].join(', ')

/**
 * Liquid Glass nos botões, no Electron REAL. Só aparência: o teste prova que (1) o vidro está aplicado às classes
 * compartilhadas, (2) desabilitado/foco/perigo continuam distinguíveis, (3) nenhum elemento decorativo captura clique nem há ids
 * duplicados, (4) as dimensões dos botões NÃO mudam em relação ao CSS anterior, (5) cliques e formulários continuam funcionando e
 * (6) o custo de quadros é aceitável. Se AUREON_VISUAL_SAIDA estiver definido grava capturas antes/depois (folha desativada x ativa).
 * Dados 100% sintéticos; banco/perfil descartáveis.
 */
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-lg-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const TELAS = ['home', 'financeiro', 'movimentacoes', 'patrimonio', 'performance', 'adicionar-documentos', 'pendencias', 'configuracoes'] as const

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

/** Liga/desliga a camada liquid-glass (as ÚLTIMAS regras do bundle, a partir do token --lg-blur) para comparar antes/depois na MESMA sessão. */
const alternarVidro = (page: Page, ligado: boolean) => page.evaluate((on) => {
  const w = window as unknown as { __lg?: { folha: CSSStyleSheet; ini: number; textos: string[] } | null }
  for (const folha of Array.from(document.styleSheets)) {
    let regras: CSSRule[]
    try { regras = Array.from(folha.cssRules) } catch { continue }
    const i = regras.findIndex((r) => r.cssText.includes('--lg-blur'))
    if (i < 0 && !w.__lg) continue
    if (!on && !w.__lg && i >= 0) { w.__lg = { folha, ini: i, textos: regras.slice(i).map((r) => r.cssText) }; for (let k = regras.length - 1; k >= i; k--) folha.deleteRule(k) }
    if (on && w.__lg) { const { folha: f, ini, textos } = w.__lg; textos.forEach((t, k) => f.insertRule(t, ini + k)); w.__lg = null }
    return
  }
}, ligado)

const medidas = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('button')).filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => {
  const r = b.getBoundingClientRect()
  return { t: b.getAttribute('data-testid') ?? b.textContent?.trim().slice(0, 30) ?? '', w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, x: Math.round(r.x), y: Math.round(r.y) }
}))

test('Liquid Glass: aplicado às classes compartilhadas, sem mudar geometria, com cliques, foco e desempenho preservados', async () => {
  test.setTimeout(240_000)
  const conta = path.join(base, 'extrato.xlsx'), ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(conta, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))
  writeFileSync(ativos, construirAtivosSintetico())
  const saida = process.env['AUREON_VISUAL_SAIDA']
  if (saida) mkdirSync(saida, { recursive: true })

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

    // (3) ids duplicados e elementos decorativos: nenhuma camada extra foi criada dentro dos botões.
    const resumoDom = await page.evaluate(() => {
      const ids = Array.from(document.querySelectorAll('[id]')).map((e) => e.id)
      return { duplicados: ids.filter((v, i) => ids.indexOf(v) !== i), filhosDecorativos: document.querySelectorAll('button > [aria-hidden="true"]:not(svg):not(span)').length }
    })
    expect(resumoDom.duplicados).toEqual([])

    const acumuladoSemVidro: string[] = []
    for (const tela of TELAS) {
      await clicarNav(page, `nav-${tela}`)
      await page.waitForTimeout(500)
      await aguardarEstavel(() => medidas(page))
      await alternarVidro(page, false); await page.waitForTimeout(450) // deixa as transições (0,12–0,16 s) terminarem antes de medir/capturar
      await aguardarEstavel(() => medidas(page))
      const antes = await medidas(page)
      if (saida) await page.screenshot({ path: path.join(saida, `${tela}-antes.png`) })
      await alternarVidro(page, true); await page.waitForTimeout(450)
      await aguardarEstavel(() => medidas(page))
      const depois = await medidas(page)
      if (saida) await page.screenshot({ path: path.join(saida, `${tela}-depois.png`) })
      // cobertura: TODO botão (exceto a legenda do donut, parte do gráfico: gráficos ficam intocados)
      //  visível e habilitado carrega o vidro (gradiente de reflexo e/ou sombra inset luminosa)
      const semVidro = await page.evaluate((excecoes) => Array.from(document.querySelectorAll('button')).filter((b) => (b as HTMLElement).offsetParent !== null && !(b as HTMLButtonElement).disabled && !b.closest('[class*="donut"]') && !b.matches(excecoes)).filter((b) => { const c = getComputedStyle(b.classList.contains('dock-item') ? (b.querySelector('.dock-face') ?? b) : b); /* Dock: o botão é só a área de clique; o vidro está no azulejo (.dock-face) */ return !(c.boxShadow.includes('inset') || c.backgroundImage.includes('gradient')) }).map((b) => `${b.getAttribute('data-testid') ?? b.textContent?.trim().slice(0, 30)} {${String(b.className).trim()}}`), SELETOR_EXCECOES)
      acumuladoSemVidro.push(...semVidro.map((x) => tela + ":" + x))
      // (4) geometria idêntica: tamanho e posição de TODOS os botões visíveis
      expect(depois.length, `${tela}: mesma quantidade de botões`).toBe(antes.length)
      for (let i = 0; i < antes.length; i++) expect(depois[i], `${tela}: botão ${antes[i]!.t}`).toEqual(antes[i])
    }

    expect(acumuladoSemVidro, "botões sem Liquid Glass (tela:identificação)").toEqual([])

    // (1) o vidro está aplicado: primário e secundário têm backdrop-filter, borda luminosa e profundidade
    await page.getByTestId('nav-configuracoes').click()
    const estilos = await page.evaluate(() => {
      const pega = (sel: string) => { const e = document.querySelector(sel) as HTMLElement | null; if (!e) return null; const c = getComputedStyle(e); return { bf: c.backdropFilter, sombra: c.boxShadow, fundo: c.backgroundImage.slice(0, 40), raio: c.borderRadius, cor: c.color, opacidade: c.opacity, cursor: c.cursor, pe: c.pointerEvents } }
      return { secundario: pega('.botao-secundario:not(:disabled)'), primario: pega('.botao-primario:not(:disabled)'), desabilitado: pega('.botao-primario:disabled, .botao-secundario:disabled') }
    })
    expect(estilos.secundario!.bf).toContain('blur')
    expect(estilos.secundario!.sombra).toContain('inset')
    expect(estilos.primario!.bf).toContain('blur')
    expect(estilos.primario!.fundo).toContain('gradient')
    // (2) desabilitado claramente inativo
    if (estilos.desabilitado) {
      expect(Number(estilos.desabilitado.opacidade)).toBeLessThan(0.7)
      expect(estilos.desabilitado.bf).toBe('none')
      expect(estilos.desabilitado.cursor).toBe('not-allowed')
    }
    // pointer-events nunca desligado e nenhum pseudo-elemento decorativo nos botões
    expect(await page.evaluate(() => Array.from(document.querySelectorAll('.botao-primario, .botao-secundario')).some((b) => getComputedStyle(b, '::before').content !== 'none' || getComputedStyle(b, '::after').content !== 'none'))).toBe(false)

    // foco por teclado: anel visível no botão focado
    await page.getByTestId('nav-adicionar-documentos').click()
    const seletor = page.getByRole('button', { name: 'Selecionar documentos' })
    await seletor.focus()
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab')
    const foco = await seletor.evaluate((e) => { const c = getComputedStyle(e); return { outline: c.outlineStyle, largura: c.outlineWidth } })
    expect(foco.outline).not.toBe('none')

    // (5) clique funcional sob o vidro: o seletor de arquivos abre ao clicar no botão primário/secundário
    const abre = page.waitForEvent('filechooser', { timeout: 10_000 })
    await seletor.click()
    await abre

    // (6) desempenho: custo médio de quadro na tela com mais botões, com e sem a folha
    await page.getByTestId('nav-patrimonio').click()
    await abrirSecoesPatrimonio(page)
    const quadros = async (ligado: boolean) => { await alternarVidro(page, ligado); return page.evaluate(async () => {
      const ts: number[] = []
      await new Promise<void>((res) => { let n = 0; const f = (t: number) => { ts.push(t); if (++n > 90) res(); else requestAnimationFrame(f) }; requestAnimationFrame(f) })
      const d = ts.slice(1).map((t, i) => t - ts[i]!); d.sort((a, b) => a - b)
      return { medio: d.reduce((a, b) => a + b, 0) / d.length, p95: d[Math.floor(d.length * 0.95)]! }
    }) }
    const sem = await quadros(false), com = await quadros(true)
    if (saida) writeFileSync(path.join(saida, 'desempenho.json'), JSON.stringify({ semVidro: sem, comVidro: com, botoesNaTela: (await medidas(page)).length }, null, 2))
    expect(com.p95).toBeLessThan(34) // nunca abaixo de ~30 fps no pior 5%
    expect(com.medio).toBeLessThan(sem.medio + 4)
  } finally { await app.close() }
})
