import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { resolverCarteirasSemTitular } from './helpers-patrimonio.js'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'

/**
 * Navegação principal em menu de roleta — Electron REAL, banco/perfil descartáveis, % SINTÉTICOS.
 * Cobre o que o jsdom não mede: geometria em repouso, ampliação ao passar o mouse, rótulo à direita, selo, teclado, movimento reduzido,
 * janela baixa, gaveta aberta e ausência de sobreposição/rolagem horizontal nas resoluções de referência. Requer `npm run build`.
 */
const MODULOS = ['home', 'adicionar-documentos', 'movimentacoes', 'patrimonio', 'pendencias', 'configuracoes'] as const
const TITULOS: Record<(typeof MODULOS)[number], string> = { home: 'Visão geral', 'adicionar-documentos': 'Documentos', movimentacoes: 'Despesas', patrimonio: 'Patrimônio', pendencias: 'Pendências', configuracoes: 'Configurações' }
const RESOLUCOES = [[1366, 768], [1536, 864], [1920, 1080], [2560, 1080], [3440, 1440]] as const

let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-dock-'))
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // handle do SQLite no Windows; pasta temporária descartável
  }
})

async function lancar(tamanhoRealDaJanela = false): Promise<{ app: ElectronApplication; w: Page }> {
  const env: Record<string, string | undefined> = {
    ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'), APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
    AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json'), AUREON_SEM_CONFIG_PROJETO: 'true'
  }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`], env })
  const w = await app.firstWindow()
  await w.waitForLoadState('domcontentloaded')
  if (!tamanhoRealDaJanela) await w.setViewportSize({ width: 1366, height: 768 })
  await expect(w.getByTestId('nav-home')).toBeVisible()
  return { app, w }
}

const caixa = (w: Page, testid: string) => w.getByTestId(testid).evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, direita: r.right, baixo: r.bottom } })
const larguras = (w: Page) => w.evaluate((ids) => ids.map((id) => Math.round(document.querySelector<HTMLElement>(`[data-testid="nav-${id}"]`)!.getBoundingClientRect().width * 10) / 10), [...MODULOS])
const afastarMouse = async (w: Page) => { const v = w.viewportSize() ?? (await w.evaluate(() => ({ width: innerWidth, height: innerHeight }))); await w.mouse.move(Math.round(v.width * 0.6), Math.round(v.height * 0.6)) }
/** Espera a mola assentar: todas as larguras iguais por duas leituras seguidas. */
async function emRepouso(w: Page): Promise<number> {
  let anterior = ''
  await expect.poll(async () => { const l = await larguras(w); const chave = l.join(','); const estavel = chave === anterior && new Set(l).size === 1; anterior = chave; return estavel }, { timeout: 5_000, intervals: [120] }).toBe(true)
  return (await larguras(w))[0]!
}

test('Dock: seis módulos, item ativo, geometria em repouso e ampliação com rótulo ao passar o mouse', async () => {
  test.setTimeout(180_000)
  const { app, w } = await lancar()
  try {
    // ---- navegação: os seis destinos abrem a tela certa e só o clicado fica como atual
    const botoes = w.getByRole('navigation', { name: 'Navegação principal' }).getByRole('button')
    await expect(botoes).toHaveCount(6)
    for (const id of MODULOS) {
      await w.getByTestId(`nav-${id}`).click()
      await expect(w.getByRole('heading', { level: 1, name: TITULOS[id], exact: true })).toBeVisible()
      await expect(w.getByTestId(`nav-${id}`)).toHaveAttribute('aria-current', 'page')
      await expect(w.locator('.app-nav [aria-current="page"]')).toHaveCount(1)
      await expect(w.locator('.app-nav .dock-dot')).toHaveCount(1) // indicador além da cor
    }
    await w.getByTestId('nav-home').click()
    await afastarMouse(w)

    // ---- repouso: itens iguais (48px), dock dentro do trilho, conteúdo começa depois do trilho
    expect(await emRepouso(w)).toBe(48)
    const geo = await w.evaluate(() => {
      const r = (s: string) => document.querySelector(s)!.getBoundingClientRect()
      const nav = r('.app-nav'), dock = r('.app-nav .dock'), conteudo = r('.app-content'), logo = r('.app-nav__logo')
      return { navLargura: nav.width, navDireita: nav.right, dockEsq: dock.left, dockDir: dock.right, dockTopo: dock.top, dockBaixo: dock.bottom, navBaixo: nav.bottom, conteudoEsq: conteudo.left, logoBaixo: logo.bottom, posicao: getComputedStyle(document.querySelector('.app-nav .dock')!).position }
    })
    expect(geo.navLargura).toBe(126)
    expect(geo.conteudoEsq, 'o conteúdo começa onde o trilho termina (espaço estrutural, sem sobreposição)').toBeGreaterThanOrEqual(geo.navDireita)
    expect(geo.dockEsq).toBeGreaterThan(0)
    expect(geo.dockDir).toBeLessThan(geo.navDireita)
    expect(geo.dockTopo, 'o dock fica abaixo da marca').toBeGreaterThan(geo.logoBaixo)
    expect(geo.dockBaixo).toBeLessThan(geo.navBaixo)

    // ---- hover: o item sob o cursor cresce, os vizinhos crescem menos, os distantes ficam no tamanho base; nada invade o conteúdo
    await w.getByTestId('nav-movimentacoes').hover()
    await expect.poll(async () => (await larguras(w))[2]!, { timeout: 5_000 }).toBeGreaterThan(62)
    await w.waitForTimeout(500)
    const [home, docs, desp, pat, pend, conf] = (await larguras(w)) as [number, number, number, number, number, number]
    expect(desp).toBeGreaterThan(62)
    expect(desp).toBeLessThanOrEqual(66.5)
    expect(docs).toBeGreaterThan(48)
    expect(docs).toBeLessThan(desp)
    expect(pat).toBeGreaterThan(48)
    expect(pat).toBeLessThan(desp)
    expect(home).toBeLessThan(docs)
    expect(conf).toBeLessThan(pat)
    expect(pend).toBeLessThanOrEqual(pat)
    expect((await caixa(w, 'nav-movimentacoes')).direita, 'o ícone ampliado não passa do trilho').toBeLessThanOrEqual(geo.navDireita)

    // rótulo (tooltip) visível, à direita do item, inteiro dentro da janela e por cima do conteúdo
    const dica = await w.getByTestId('nav-movimentacoes').locator('.dock-label').evaluate((e) => {
      const r = e.getBoundingClientRect()
      // O rótulo tem `pointer-events: none` (elementFromPoint não o enxerga): a prova de empilhamento é o trilho subir de camada enquanto está em uso.
      return { texto: e.textContent, opacidade: Number(getComputedStyle(e).opacity), esq: r.left, dir: r.right, topo: r.top, baixo: r.bottom, camadaDoTrilho: getComputedStyle(document.querySelector('.app-nav')!).zIndex }
    })
    expect(dica.texto).toBe('Despesas')
    expect(dica.opacidade).toBe(1)
    expect(dica.esq).toBeGreaterThan((await caixa(w, 'nav-movimentacoes')).direita)
    expect(dica.dir).toBeLessThan(1366)
    expect(dica.topo).toBeGreaterThan(0)
    expect(dica.camadaDoTrilho, 'em uso, o trilho fica acima do conteúdo: o rótulo não some atrás dele').toBe('7')
    // os outros rótulos continuam ocultos
    expect(await w.getByTestId('nav-home').locator('.dock-label').evaluate((e) => getComputedStyle(e).opacity)).toBe('0')

    // ---- ao sair, volta suavemente ao repouso e o rótulo some
    await afastarMouse(w)
    expect(await emRepouso(w)).toBe(48)
    await expect.poll(() => w.getByTestId('nav-movimentacoes').locator('.dock-label').evaluate((e) => getComputedStyle(e).opacity)).toBe('0')
    expect(await w.evaluate(() => getComputedStyle(document.querySelector('.app-nav')!).zIndex), 'em repouso o trilho volta à camada normal (gavetas e modais o cobrem)').toBe('auto')
    // clicar com o item ampliado navega normalmente
    await w.getByTestId('nav-patrimonio').hover()
    await w.getByTestId('nav-patrimonio').click()
    await expect(w.getByRole('heading', { level: 1, name: 'Patrimônio', exact: true })).toBeVisible()
  } finally {
    await app.close()
  }
})

test('Dock: teclado (foco visível, setas, Enter, rótulo no foco) e movimento reduzido (sem ampliação)', async () => {
  test.setTimeout(180_000)
  const { app, w } = await lancar()
  try {
    await afastarMouse(w)
    await emRepouso(w)
    // Tab a partir do início do documento chega ao primeiro item do dock
    await w.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await w.keyboard.press('Tab')
    await expect(w.getByTestId('nav-home')).toBeFocused()
    await w.keyboard.press('ArrowDown')
    await w.keyboard.press('ArrowDown')
    await expect(w.getByTestId('nav-movimentacoes')).toBeFocused()
    const foco = await w.getByTestId('nav-movimentacoes').evaluate((e) => {
      const face = e.querySelector('.dock-face')!
      const cs = getComputedStyle(face)
      return { visivel: e.matches(':focus-visible'), contorno: cs.outlineStyle, espessura: cs.outlineWidth, dica: getComputedStyle(e.querySelector('.dock-label')!).opacity }
    })
    expect(foco).toMatchObject({ visivel: true, contorno: 'solid', espessura: '2px' })
    await expect.poll(() => w.getByTestId('nav-movimentacoes').locator('.dock-label').evaluate((e) => getComputedStyle(e).opacity)).toBe('1') // rótulo também no foco
    await w.keyboard.press('Enter')
    await expect(w.getByRole('heading', { level: 1, name: 'Despesas', exact: true })).toBeVisible()
    await expect(w.getByTestId('nav-movimentacoes')).toHaveAttribute('aria-current', 'page')
    await w.keyboard.press('End')
    await expect(w.getByTestId('nav-configuracoes')).toBeFocused()
    await w.keyboard.press('ArrowDown') // ciclo
    await expect(w.getByTestId('nav-home')).toBeFocused()
    await w.keyboard.press('Space')
    await expect(w.getByRole('heading', { level: 1, name: 'Visão geral', exact: true })).toBeVisible()
    // área clicável suficiente
    const alvo = await caixa(w, 'nav-configuracoes')
    expect(alvo.w).toBeGreaterThanOrEqual(44)
    expect(alvo.h).toBeGreaterThanOrEqual(44)

    // ---- movimento reduzido: nenhum item cresce com o mouse nem com o foco; navegação intacta
    await w.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await w.emulateMedia({ reducedMotion: 'reduce' })
    await expect(w.locator('.app-nav .dock')).toHaveAttribute('data-reduced-motion', '')
    await afastarMouse(w)
    expect(await emRepouso(w)).toBe(48)
    await w.getByTestId('nav-patrimonio').hover()
    await w.waitForTimeout(700)
    expect(new Set(await larguras(w)), 'sem ampliação com movimento reduzido').toEqual(new Set([48]))
    await expect.poll(() => w.getByTestId('nav-patrimonio').locator('.dock-label').evaluate((e) => getComputedStyle(e).opacity)).toBe('1') // o rótulo continua disponível
    await w.getByTestId('nav-patrimonio').click()
    await expect(w.getByRole('heading', { level: 1, name: 'Patrimônio', exact: true })).toBeVisible()
    await w.getByTestId('nav-pendencias').focus()
    await w.keyboard.press('ArrowDown')
    await w.waitForTimeout(400)
    expect(new Set(await larguras(w))).toEqual(new Set([48]))
    // desligar a preferência devolve a ampliação sem recarregar
    await w.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(w.locator('.app-nav .dock')).not.toHaveAttribute('data-reduced-motion', '')
    await w.getByTestId('nav-patrimonio').hover()
    await expect.poll(async () => (await larguras(w))[3]!, { timeout: 5_000 }).toBeGreaterThan(62)
  } finally {
    await app.close()
  }
})

test('Dock: selo de pendências acompanha importações e decisões na hora; indicadores não são reiniciados; gaveta cobre o dock', async () => {
  test.setTimeout(240_000)
  const extrato = path.join(dir, 'conta-sintetica.xlsx')
  writeFileSync(extrato, await construirBancoASintetico([
    LINHA_SALDO_ANTERIOR,
    ['03/04/2026', 'Entrada sintetica', 'Origem sintetica', '50001', '10.500,00', 'Entrada'],
    ['12/04/2026', 'Compra sintetica unica', 'Estabelecimento sintetico', '20001', '-154,56', 'Saída']
  ]))
  const ativos = path.join(dir, 'ativos-sinteticos.xls')
  writeFileSync(ativos, construirAtivosSintetico())
  const { app, w } = await lancar()
  try {
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    await w.getByTestId('nav-adicionar-documentos').click()
    await w.getByTestId('input-arquivo').setInputFiles([extrato, ativos])
    await expect(w.getByTestId('progresso-importacao')).toContainText('Importação concluída', { timeout: 90_000 })
    // o documento sem mês criou uma decisão: o selo aparece SEM trocar de tela
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1', { timeout: 15_000 })
    await expect(w.getByTestId('nav-pendencias')).toHaveAttribute('aria-label', 'Pendências: 1 decisão')

    // o selo fica preso ao ícone: visível em repouso e com o item ampliado, sem ser cortado pelo painel nem pela janela
    const seloVisivel = async () => w.getByTestId('nav-selo-pendencias').evaluate((e) => {
      const r = e.parentElement!.getBoundingClientRect()
      const item = e.closest('.dock-item')!.getBoundingClientRect()
      // Nenhum ancestral até o painel recorta o selo (ele tem `pointer-events: none`, então elementFromPoint não serve de prova).
      let semRecorte = true
      for (let a = e.parentElement; a && !a.classList.contains('app-nav'); a = a.parentElement) if (getComputedStyle(a).overflow !== 'visible') semRecorte = false
      const cs = getComputedStyle(e.parentElement!)
      return { dentroDaJanela: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, noTopo: semRecorte && cs.visibility === 'visible' && cs.display !== 'none' && Number(cs.opacity) === 1, largura: r.width, cantoDoItem: r.right >= item.right - 14 && r.top <= item.top + 14 }
    })
    await afastarMouse(w)
    await emRepouso(w)
    const repouso = await seloVisivel()
    expect(repouso).toMatchObject({ dentroDaJanela: true, noTopo: true, cantoDoItem: true })
    await w.getByTestId('nav-pendencias').hover()
    await expect.poll(async () => (await larguras(w))[4]!, { timeout: 5_000 }).toBeGreaterThan(62)
    await w.waitForTimeout(400)
    const ampliado = await seloVisivel()
    expect(ampliado).toMatchObject({ dentroDaJanela: true, noTopo: true, cantoDoItem: true })
    expect(ampliado.largura, 'o selo é ampliado junto com o ícone').toBeGreaterThan(repouso.largura)
    await afastarMouse(w)

    // decisão tomada (mês informado): o selo some na hora, ainda na mesma tela
    const formulario = w.locator('[data-testid^="declarar-competencia-"]')
    await formulario.getByLabel('Ano do documento').selectOption('2026')
    await formulario.getByLabel('Mês do documento').selectOption('4')
    await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(formulario).toHaveCount(0, { timeout: 15_000 })
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1') // Resta só a carteira sem titular
    await resolverCarteirasSemTitular(w)
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveCount(0, { timeout: 15_000 })
    await expect(w.getByTestId('nav-pendencias')).toHaveAttribute('aria-label', 'Pendências')

    // ---- indicadores financeiros: iguais antes e depois de passear pelo dock (a navegação é a mesma de antes; nada é recalculado pela animação)
    await w.getByTestId('nav-movimentacoes').click()
    await w.getByTestId('aba-movimentacoes').click()
    await expect(w.getByTestId('despesas-resumo')).toContainText('2 movimentações', { timeout: 20_000 })
    const antes = await w.getByTestId('despesas-resumo').innerText()
    for (const id of ['patrimonio', 'pendencias', 'configuracoes', 'home'] as const) { await w.getByTestId(`nav-${id}`).hover(); await w.getByTestId(`nav-${id}`).click() }
    await w.getByTestId('nav-movimentacoes').click()
    await w.getByTestId('aba-movimentacoes').click()
    await expect(w.getByTestId('despesas-resumo')).toContainText('2 movimentações', { timeout: 20_000 })
    expect(await w.getByTestId('despesas-resumo').innerText()).toBe(antes)
    // passar o mouse pelo dock não troca de tela nem mexe nos números
    for (const id of MODULOS) await w.getByTestId(`nav-${id}`).hover()
    await afastarMouse(w)
    await expect(w.getByRole('heading', { level: 1, name: 'Despesas', exact: true })).toBeVisible()
    expect(await w.getByTestId('despesas-resumo').innerText()).toBe(antes)

    // ---- gaveta aberta: o véu cobre o dock (ele não flutua por cima), e a gaveta não é coberta
    await w.getByTestId('nav-patrimonio').click()
    await w.getByRole('button', { name: 'Fontes e documentos' }).first().click()
    await expect(w.locator('.gaveta')).toBeVisible()
    const sobGaveta = await w.evaluate(() => {
      const item = document.querySelector('[data-testid="nav-home"]')!.getBoundingClientRect()
      const noPonto = document.elementFromPoint(item.left + item.width / 2, item.top + item.height / 2)
      const g = document.querySelector('.gaveta')!.getBoundingClientRect()
      const nav = document.querySelector('.app-nav')!.getBoundingClientRect()
      return { dockCoberto: !noPonto?.closest('.app-nav'), gavetaLivre: g.left >= nav.right }
    })
    expect(sobGaveta).toEqual({ dockCoberto: true, gavetaLivre: true })
    await w.keyboard.press('Escape')
    await expect(w.locator('.gaveta')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('Dock: resoluções de referência e janela baixa — todos os módulos acessíveis, sem sobreposição nem rolagem horizontal', async () => {
  test.setTimeout(240_000)
  const { app, w } = await lancar()
  try {
    const medir = () => w.evaluate((ids) => {
      const nav = document.querySelector('.app-nav')!.getBoundingClientRect()
      const dock = document.querySelector('.app-nav .dock')!.getBoundingClientRect()
      const conteudo = document.querySelector('.app-content')!.getBoundingClientRect()
      const itens = ids.map((id) => document.querySelector(`[data-testid="nav-${id}"]`)!.getBoundingClientRect())
      return {
        rolagemHorizontal: document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth,
        navLargura: nav.width, conteudoEsq: conteudo.left, navDireita: nav.right,
        dockDentro: dock.top >= nav.top && dock.bottom <= nav.bottom && dock.left >= nav.left && dock.right <= nav.right,
        itensNaJanela: itens.every((r) => r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth),
        semSobreporEntreSi: itens.every((r, i) => i === 0 || r.top >= itens[i - 1]!.bottom - 0.5),
        menorItem: Math.min(...itens.map((r) => r.width))
      }
    }, [...MODULOS])

    for (const [largura, altura] of RESOLUCOES) {
      await w.setViewportSize({ width: largura, height: altura })
      for (const id of ['home', 'patrimonio', 'movimentacoes'] as const) {
        await w.getByTestId(`nav-${id}`).click()
        await afastarMouse(w)
        await emRepouso(w)
        const m = await medir()
        expect(m, `${largura}x${altura} · ${id}`).toMatchObject({ rolagemHorizontal: false, navLargura: 126, dockDentro: true, itensNaJanela: true, semSobreporEntreSi: true, menorItem: 48 })
        expect(m.conteudoEsq).toBeGreaterThanOrEqual(m.navDireita)
      }
      // com o item ampliado continua tudo dentro do trilho
      await w.getByTestId('nav-patrimonio').hover()
      await expect.poll(async () => (await larguras(w))[3]!, { timeout: 5_000 }).toBeGreaterThan(62)
      expect((await caixa(w, 'nav-patrimonio')).direita).toBeLessThanOrEqual(126)
      expect((await medir()).rolagemHorizontal).toBe(false)
    }

    // ---- janelas menores: o dock reduz a escala; Configurações e os demais continuam visíveis e clicáveis
    for (const [largura, altura] of [[1024, 600], [960, 520], [900, 420]] as const) {
      await w.setViewportSize({ width: largura, height: altura })
      await afastarMouse(w)
      await emRepouso(w)
      const m = await medir()
      expect(m, `${largura}x${altura}`).toMatchObject({ rolagemHorizontal: false, dockDentro: true, itensNaJanela: true, semSobreporEntreSi: true })
      expect(m.menorItem, 'alvo ainda utilizável na menor janela').toBeGreaterThanOrEqual(24)
      for (const id of MODULOS) {
        await w.getByTestId(`nav-${id}`).click()
        await expect(w.getByRole('heading', { level: 1, name: TITULOS[id], exact: true })).toBeVisible()
      }
    }
  } finally {
    await app.close()
  }
})

test('Dock: legendas permanentes em todas as resoluções e dica que reaparece depois do clique', async () => {
  test.setTimeout(240_000)
  const { app, w } = await lancar()
  try {
    const legendas = () => w.evaluate((ids) => {
      const painel = document.querySelector('.app-nav .dock')!.getBoundingClientRect()
      const conteudo = document.querySelector('.app-content')!.getBoundingClientRect().left
      const linhas = ids.map((id) => {
        const item = document.querySelector(`[data-testid="nav-${id}"]`)!
        const c = item.querySelector('.dock-caption') as HTMLElement | null
        const r = c?.getBoundingClientRect()
        const cs = c ? getComputedStyle(c) : null
        return { id, texto: c?.textContent ?? null, visivel: !!c && cs!.display !== 'none' && cs!.visibility !== 'hidden' && Number(cs!.opacity) > 0, fonte: cs ? parseFloat(cs.fontSize) : 0, peso: cs ? Number(cs.fontWeight) : 0, topo: r?.top ?? 0, baixo: r?.bottom ?? 0, esq: r?.left ?? 0, dir: r?.right ?? 0, tileTopo: item.getBoundingClientRect().top, tileBaixo: item.getBoundingClientRect().bottom }
      })
      return { painelEsq: painel.left, painelDir: painel.right, conteudo, linhas }
    }, [...MODULOS])

    for (const [largura, altura] of RESOLUCOES) {
      await w.setViewportSize({ width: largura, height: altura })
      await w.getByTestId('nav-movimentacoes').click()
      await afastarMouse(w)
      await emRepouso(w)
      const m = await legendas()
      expect(m.linhas.map((l) => l.texto), `${largura}x${altura}: nomes permanentes`).toEqual(MODULOS.map((id) => TITULOS[id]))
      m.linhas.forEach((l, i) => {
        expect(l.visivel, `${largura}x${altura} ${l.id}: legenda visível sem passar o mouse`).toBe(true)
        expect(l.fonte, `${l.id}: legível (>= 13,5px)`).toBeGreaterThanOrEqual(13.5)
        expect(l.esq, `${l.id}: legenda dentro do painel`).toBeGreaterThanOrEqual(m.painelEsq)
        expect(l.dir, `${l.id}: legenda dentro do painel`).toBeLessThanOrEqual(m.painelDir)
        expect(l.dir, `${l.id}: legenda não invade o conteúdo`).toBeLessThanOrEqual(m.conteudo)
        const proximo = m.linhas[i + 1]
        if (proximo) expect(l.baixo, `${l.id}: legenda não encosta no próximo ícone`).toBeLessThanOrEqual(proximo.tileTopo)
        expect(l.peso, `${l.id}: só o módulo atual em negrito`).toBe(l.id === 'movimentacoes' ? 600 : 500)
      })
      // ampliar um item não desloca o conteúdo nem tira a legenda do painel
      await w.getByTestId('nav-patrimonio').hover()
      await expect.poll(async () => (await larguras(w))[3]!, { timeout: 5_000 }).toBeGreaterThan(62)
      await w.waitForTimeout(400)
      const ampliado = await legendas()
      expect(ampliado.conteudo, 'a ampliação não desloca o conteúdo').toBe(m.conteudo)
      ampliado.linhas.forEach((l) => { expect(l.esq).toBeGreaterThanOrEqual(ampliado.painelEsq); expect(l.dir).toBeLessThanOrEqual(ampliado.painelDir) })
      expect((await medirRolagem(w)).horizontal, `${largura}x${altura}: sem rolagem horizontal`).toBe(false)
    }

    // ----: dica após o clique
    await w.setViewportSize({ width: 1366, height: 768 })
    await afastarMouse(w)
    await emRepouso(w)
    const dica = (id: string) => w.getByTestId(`nav-${id}`).locator('.dock-label').evaluate((e) => Number(getComputedStyle(e).opacity))
    await w.getByTestId('nav-patrimonio').hover()
    await expect.poll(() => dica('patrimonio')).toBe(1)
    await w.getByTestId('nav-patrimonio').click()
    await expect.poll(() => dica('patrimonio'), { message: 'logo após o clique a dica sai de cima do conteúdo recém-aberto' }).toBe(0)
    await afastarMouse(w)
    await w.getByTestId('nav-patrimonio').hover()
    await expect.poll(() => dica('patrimonio'), { message: 'ao voltar ao mesmo ícone a dica reaparece' }).toBe(1)
    // a legenda permanente nunca depende da dica
    expect(await w.getByTestId('nav-patrimonio').locator('.dock-caption').evaluate((e) => Number(getComputedStyle(e).opacity))).toBe(1)
    // por teclado a dica aparece mesmo no item recém-aberto
    await afastarMouse(w)
    await w.getByTestId('nav-pendencias').focus()
    await w.keyboard.press('Enter')
    await expect(w.getByTestId('nav-pendencias')).toHaveAttribute('aria-current', 'page')
    await w.keyboard.press('Shift+Tab')
    await w.keyboard.press('Tab')
    await expect.poll(() => dica('pendencias')).toBe(1)
  } finally {
    await app.close()
  }
})

const medirRolagem = (w: Page) => w.evaluate(() => ({ horizontal: document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth }))

test('Dock: na janela nativa de tamanho mínimo (minWidth/minHeight do main) as seis legendas permanecem visíveis e os seis módulos são acionáveis', async () => {
  test.setTimeout(120_000)
  const { app, w } = await lancar(true) // sem viewport emulado: vale o tamanho REAL da janela
  try {
    const minimo = await app.evaluate(({ BrowserWindow }) => {
      const janela = BrowserWindow.getAllWindows()[0]!
      const [largura, altura] = janela.getMinimumSize()
      janela.setSize(largura!, altura!) // tamanho EXTERNO mínimo: é o menor que a pessoa consegue obter
      return { largura, altura }
    })
    await expect.poll(() => w.evaluate(() => innerHeight), { timeout: 5_000 }).toBeLessThanOrEqual(minimo.altura)
    await w.evaluate(() => new Promise((r) => setTimeout(r, 600)))
    await afastarMouse(w)
    await emRepouso(w)
    const estado = await w.evaluate((ids) => ({
      janela: { largura: innerWidth, altura: innerHeight },
      compacto: document.querySelector('.app-nav .dock')!.hasAttribute('data-compacto'),
      legendas: ids.map((id) => { const c = document.querySelector(`[data-testid="nav-${id}"] .dock-caption`) as HTMLElement | null; return c && getComputedStyle(c).display !== 'none' ? c.textContent : null }),
      todosNaJanela: ids.every((id) => { const r = document.querySelector(`[data-testid="nav-${id}"]`)!.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })
    }), [...MODULOS])
    expect(estado.compacto, `janela ${estado.janela.largura}x${estado.janela.altura}: o dock não entra em modo compacto`).toBe(false)
    expect(estado.legendas).toEqual(MODULOS.map((id) => TITULOS[id]))
    expect(estado.todosNaJanela).toBe(true)
    for (const id of MODULOS) {
      await w.getByTestId(`nav-${id}`).click()
      await expect(w.getByRole('heading', { level: 1, name: TITULOS[id], exact: true })).toBeVisible()
    }
    if (process.env['AUREON_CAPTURAS_QF']) await w.screenshot({ path: path.join(process.env['AUREON_CAPTURAS_QF'], '13-janela-minima-nativa.png') })
    console.log('JANELA MINIMA', JSON.stringify(estado.janela), JSON.stringify(minimo))
  } finally {
    await app.close()
  }
})
