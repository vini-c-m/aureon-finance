import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { abrirAppComDadosSinteticos, capturar } from './helpers-insights.js'

/**
 * Retrospectiva, Calendário de gastos, Tour e Fluxo do dinheiro no Electron REAL, banco descartável e % sintéticos
 * (conta com 3 meses: compra no dia 2 de cada mês, categorizada pela UI; entrada no dia 3). O helper deixa Despesas aberta em março; a Home abre em maio.
 */
let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-caso68-'))
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[teste] não foi possível limpar ${dir}: ${(e as Error).message}`)
  }
})

const aguardar = (ms = 600) => new Promise((r) => setTimeout(r, ms))
const semRolagemHorizontal = async (page: Page, rotulo: string) => {
  const r = await page.evaluate(() => {
    const c = document.querySelector('.app-content__corpo') as HTMLElement
    return { sw: c.scrollWidth, cw: c.clientWidth, doc: document.documentElement.scrollWidth, iw: window.innerWidth }
  })
  expect(r.sw, `${rotulo}: corpo sem rolagem horizontal`).toBeLessThanOrEqual(r.cw)
  expect(r.doc, `${rotulo}: página sem rolagem horizontal`).toBeLessThanOrEqual(r.iw)
}
const cartaoSemEstouro = async (page: Page, testId: string, rotulo: string) => {
  const estourou = await page.getByTestId(testId).evaluate((el) => el.scrollWidth > el.clientWidth + 2)
  expect(estourou, `${rotulo}: ${testId} sem estouro horizontal`).toBe(false)
}
const irParaResumoDespesas = async (page: Page) => {
  await page.getByTestId('nav-movimentacoes').click()
  await page.getByTestId('aba-financeiro').click()
  await expect(page.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 20_000 })
}

test('Os quatro recursos aparecem na Home e em Despesas nas larguras 1440, 1920, 2560 e 3440 px, sem rolagem horizontal', async () => {
  test.setTimeout(300_000)
  const { app, page, erros } = await abrirAppComDadosSinteticos(dir)
  try {
    for (const [w, h] of [[1440, 900], [1920, 1080], [2560, 1200], [3440, 1440]] as const) {
      await page.setViewportSize({ width: w, height: h })
      await aguardar(800)
      await page.getByTestId('nav-home').click()
      for (const id of ['retrospectiva-mes', 'calendario-gastos', 'fluxo-dinheiro']) {
        await expect(page.getByTestId(id), `Home ${w}: ${id}`).toBeVisible({ timeout: 20_000 })
        await cartaoSemEstouro(page, id, `Home ${w}`)
      }
      await expect(page.getByTestId('calendario-grade')).toBeVisible()
      await semRolagemHorizontal(page, `Home ${w}`)
      await capturar(page, `caso68-home-${w}`)
      await irParaResumoDespesas(page)
      for (const id of ['calendario-gastos', 'fluxo-dinheiro']) {
        await expect(page.getByTestId(id), `Despesas ${w}: ${id}`).toBeVisible({ timeout: 20_000 })
        await cartaoSemEstouro(page, id, `Despesas ${w}`)
      }
      await semRolagemHorizontal(page, `Despesas ${w}`)
      await capturar(page, `caso68-despesas-${w}`)
    }
    expect(erros, 'sem erros no console').toEqual([])
  } finally {
    await app.close()
  }
})

test('Calendário: dia com lançamento abre as movimentações; dia sem lançamento nunca vira "sem despesa"; o total fecha com a categoria; Ocultar valores', async () => {
  test.setTimeout(240_000)
  const { app, page } = await abrirAppComDadosSinteticos(dir)
  try {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await irParaResumoDespesas(page)
    const cal = page.getByTestId('calendario-gastos')
    await expect(cal.getByTestId('calendario-dia-2')).toHaveAttribute('data-estado', 'com-lancamento', { timeout: 20_000 })
    await cal.getByTestId('calendario-dia-2').click()
    await expect(cal.getByTestId('calendario-detalhe')).toContainText('Compra sintetica A')
    await expect(cal.getByTestId('calendario-detalhe')).toContainText('R$ 50,00')
    // o total do calendário é o mesmo número de "Despesas por categoria"
    await expect(cal.getByTestId('calendario-total')).toHaveText('R$ 50,00')
    await expect(page.getByTestId('financeiro-despesas-categoria')).toContainText('50,00')
    // dia sem lançamento: cobertura não comprovada, jamais "sem despesa"
    await expect(cal.getByTestId('calendario-dia-9')).toHaveAttribute('data-estado', 'sem-lancamento')
    await cal.getByTestId('calendario-dia-9').click()
    await expect(cal.getByTestId('calendario-detalhe')).toContainText('cobertura do dia não comprovada')
    expect((await cal.innerText()).toLowerCase()).not.toContain('sem despesa')
    // teclado: seta move o foco
    await cal.getByTestId('calendario-dia-9').focus()
    await page.keyboard.press('ArrowRight')
    await expect(cal.getByTestId('calendario-dia-10')).toBeFocused()
    // Ocultar valores: nenhum número monetário nos dois cartões (texto nem aria-label)
    await page.getByTestId('botao-ocultar-valores').click()
    for (const id of ['calendario-gastos', 'fluxo-dinheiro']) {
      const t = await page.getByTestId(id).evaluate((el) => `${el.textContent} ${[...el.querySelectorAll('[aria-label],[title]')].map((n) => `${n.getAttribute('aria-label')} ${n.getAttribute('title')}`).join(' ')}`)
      expect(t, `${id} oculto`).not.toMatch(/R\$\s?\d/)
    }
    await page.getByTestId('botao-ocultar-valores').click()
  } finally {
    await app.close()
  }
})

test('Fluxo: origens × destinos fecham, não há ligação entrada→despesa, detalhe por teclado e tabela alternativa', async () => {
  test.setTimeout(240_000)
  const { app, page } = await abrirAppComDadosSinteticos(dir)
  try {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await irParaResumoDespesas(page)
    const fx = page.getByTestId('fluxo-dinheiro')
    await expect(fx.getByTestId('fluxo-svg')).toBeVisible({ timeout: 20_000 })
    const g = await fx.evaluate((el) => {
      const largura = (n: Element) => Number(n.getAttribute('data-largura'))
      const faixas = [...el.querySelectorAll('[data-testid^="fluxo-faixa-"]')]
      const esq = faixas.filter((f) => f.getAttribute('data-testid')!.startsWith('fluxo-faixa-o:') || f.getAttribute('data-testid') === 'fluxo-faixa-diferenca')
      const dir = faixas.filter((f) => !esq.includes(f))
      return { e: esq.reduce((s, f) => s + largura(f), 0), d: dir.reduce((s, f) => s + largura(f), 0), nEsq: esq.length, nDir: dir.length }
    })
    expect(g.nEsq).toBeGreaterThanOrEqual(1)
    expect(g.nDir).toBeGreaterThanOrEqual(2) // categoria + resultado
    expect(Math.abs(g.e - g.d)).toBeLessThan(0.5)
    await expect(fx.getByTestId('fluxo-no-d:cat:Alimentacao')).toBeVisible()
    await expect(fx.getByTestId('fluxo-nota')).toContainText('Não liga uma entrada a uma despesa específica')
    // teclado
    await fx.getByTestId('fluxo-no-d:cat:Alimentacao').focus()
    await page.keyboard.press('Enter')
    await expect(fx.getByTestId('fluxo-detalhe')).toContainText('Alimentacao')
    await expect(fx.getByTestId('fluxo-detalhe')).toContainText('R$ 50,00')
    await fx.locator('summary', { hasText: 'Ver como tabela' }).click()
    await expect(fx.locator('.fx__tabela table')).toContainText('Resultado do mês')
    await capturar(page, 'caso68-fluxo-1920')
  } finally {
    await app.close()
  }
})

test('Retrospectiva: abre pela Home, mostra os números do mês, respeita Ocultar valores e movimento reduzido, e fecha com Esc devolvendo o foco', async () => {
  test.setTimeout(240_000)
  const { app, page } = await abrirAppComDadosSinteticos(dir)
  try {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.getByTestId('nav-home').click()
    const botao = page.getByTestId('retrospectiva-mes-acao')
    await expect(botao).toBeVisible({ timeout: 20_000 })
    await botao.focus()
    await botao.click()
    const dialogo = page.getByRole('dialog', { name: /de maio de 2026/ })
    await expect(dialogo).toBeVisible()
    await expect(dialogo.locator('h2')).toHaveText(/^(Retrospectiva|Prévia) de maio de 2026$/)
    await expect(dialogo.getByTestId('retro-resultado')).toContainText('R$')
    await expect(dialogo.getByTestId('retro-categorias')).toContainText('Transporte')
    await expect(dialogo.getByTestId('retro-dia-maior')).toContainText('02/05')
    expect((await dialogo.innerText()).toLowerCase()).not.toMatch(/fechado|fechamento|definitiv/)
    await capturar(page, 'caso68-retrospectiva-1920')
    // movimento reduzido: sem animação nos cartões
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await dialogo.getByTestId('retrospectiva-repetir').click()
    expect(await dialogo.getByTestId('retro-entradas').evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.keyboard.press('Escape')
    await expect(dialogo).toHaveCount(0)
    await expect(botao).toBeFocused()
    // Ocultar valores com o diálogo aberto
    await page.getByTestId('botao-ocultar-valores').click()
    await botao.click()
    await expect(page.getByTestId('retrospectiva')).toBeVisible()
    await aguardar(800)
    const t = await page.getByTestId('retrospectiva').evaluate((el) => `${el.textContent} ${[...el.querySelectorAll('[aria-label],[title]')].map((n) => `${n.getAttribute('aria-label')} ${n.getAttribute('title')}`).join(' ')}`)
    expect(t).not.toMatch(/R\$\s?\d/)
    await page.keyboard.press('Escape')
    await page.getByTestId('botao-ocultar-valores').click()
  } finally {
    await app.close()
  }
})

test('Tour: 9 passos no app real, foco controlado, encerramento seguro, repetível e sem alterar nenhum número', async () => {
  test.setTimeout(240_000)
  const { app, page, erros } = await abrirAppComDadosSinteticos(dir)
  try {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('retrospectiva-mes')).toBeVisible({ timeout: 20_000 })
    const hero = async () => (await page.getByTestId('home-fluxo').innerText()).replace(/\s+/g, ' ')
    const antes = await hero()
    // convite discreto na primeira abertura; "Começar" abre o passeio
    await expect(page.getByTestId('tour-convite')).toBeVisible()
    await page.getByTestId('tour-convite-comecar').click()
    const telas = ['home', 'home', 'financeiro', 'financeiro', 'financeiro', 'patrimonio', 'pendencias', 'adicionar-documentos', 'home']
    for (let i = 0; i < 9; i += 1) {
      await expect(page.getByTestId('tour-progresso')).toHaveText(`Passo ${i + 1} de 9`)
      await expect(page.locator('.app-content__corpo')).toHaveAttribute('data-tela', telas[i]!, { timeout: 15_000 })
      await expect(page.getByTestId('tour-proximo')).toBeFocused()
      // o app por baixo fica inerte (nenhum clique nem Tab alcança uma ação)
      expect(await page.locator('.app-shell').getAttribute('inert')).not.toBeNull()
      if (i === 3 || i === 4 || i === 1) await expect(page.getByTestId('tour-luz')).toBeVisible({ timeout: 10_000 })
      if (i === 3) await capturar(page, 'caso68-tour-calendario')
      if (i === 4) {
        // o foco fica preso no passo
        for (let k = 0; k < 5; k += 1) {
          await page.keyboard.press('Tab')
          expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="tour-passo"]'))).toBe(true)
        }
        await page.getByTestId('tour-proximo').focus()
      }
      if (i === 5) {
        await page.keyboard.press('ArrowLeft')
        await expect(page.getByTestId('tour-progresso')).toHaveText('Passo 5 de 9')
        await page.keyboard.press('ArrowRight')
        await expect(page.getByTestId('tour-progresso')).toHaveText('Passo 6 de 9')
      }
      await page.getByTestId('tour-proximo').click()
    }
    await expect(page.getByTestId('tour')).toHaveCount(0)
    expect(await page.locator('.app-shell').getAttribute('inert')).toBeNull()
    // repetível, Esc encerra e o foco volta ao botão
    await page.getByTestId('botao-tour').click()
    await expect(page.getByTestId('tour-progresso')).toHaveText('Passo 1 de 9')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tour')).toHaveCount(0)
    await expect(page.getByTestId('botao-tour')).toBeFocused()
    // convite não volta (visto) e nada financeiro mudou
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('tour-convite')).toHaveCount(0)
    expect(await hero()).toBe(antes)
    expect(erros, 'sem erros no console').toEqual([])
  } finally {
    await app.close()
  }
})

test('Retrospectiva: o Fluxo ocupa o espaço de um cartão complementar (altura limitada), ao lado dos demais, em 1440 a 3440 px; Calendário declara quando nada está fora do calendário', async () => {
  test.setTimeout(240_000)
  const { app, page } = await abrirAppComDadosSinteticos(dir)
  try {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await irParaResumoDespesas(page)
    // dados sintéticos: toda compra tem dia -> a faixa diz isso e o total fecha
    await expect(page.getByTestId('calendario-fora-vazio')).toContainText('Todas as despesas de consumo deste mês têm dia no calendário')
    await page.getByTestId('nav-home').click()
    for (const [w, h] of [[1440, 900], [1920, 1080], [2560, 1300], [3440, 1440]] as const) {
      await page.setViewportSize({ width: w, height: h })
      await aguardar(700)
      await page.getByTestId('retrospectiva-mes-acao').click()
      const d = page.getByTestId('retrospectiva')
      await expect(d).toBeVisible()
      await aguardar(3500)
      const m = await d.evaluate((el) => {
        const svg = el.querySelector('[data-testid="fluxo-svg"]') as SVGElement
        const card = el.querySelector('.retro__cartao--fluxo') as HTMLElement
        const grade = el.querySelector('.retro__grade') as HTMLElement
        const cob = el.querySelector('[data-testid="retro-cobertura"]') as HTMLElement
        const rect = (e: Element) => e.getBoundingClientRect()
        return { svgH: rect(svg).height, cardW: rect(card).width, gradeW: rect(grade).width, gradeH: rect(grade).height, cardTop: rect(card).top, cobTop: rect(cob).top, estourou: card.scrollWidth > card.clientWidth + 2 }
      })
      expect(m.svgH, `${w}: altura do Sankey`).toBeLessThanOrEqual(332)
      expect(m.cardW / m.gradeW, `${w}: o cartão do Fluxo não passa de metade da grade`).toBeLessThanOrEqual(0.55)
      expect(m.gradeH, `${w}: o diálogo ficou mais baixo que os 1.400px de antes`).toBeLessThan(1250)
      expect(m.estourou, `${w}: sem estouro`).toBe(false)
      if (w >= 1920) expect(Math.abs(m.cardTop - m.cobTop), `${w}: ao lado da Cobertura`).toBeLessThan(40)
      // a interação e a acessibilidade continuam: nós focáveis, tabela alternativa
      await expect(d.getByTestId('fluxo-no-centro')).toHaveAttribute('tabindex', '0')
      await capturar(page, `caso68-retro-fluxo-${w}`)
      await page.keyboard.press('Escape')
      await expect(d).toHaveCount(0)
    }
  } finally {
    await app.close()
  }
})

