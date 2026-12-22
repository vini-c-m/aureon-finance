import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { abrirAppComDadosSinteticos, capturar } from './helpers-insights.js'

/**
 * Painel financeiro (Bento Grid, Radar, Cobertura, Tendências e Mapa de concentração) no Electron real, banco descartável e % sintéticos.
 * Cobre as salvaguardas S-1 a S-6: o layout largo só liga com largura de conteúdo suficiente (principal ≥ 1114 px, lateral ≥ 380 px), abaixo disso o layout é o de hoje
 * com o que é novo DEPOIS do conteúdo; a Animated List é uma instância só; faixas, banda de Decisões, pizza, KPIs e Composição seguem no lugar; sem rolagem horizontal.
 */
let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-painel-'))
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[teste] não foi possível limpar ${dir}: ${(e as Error).message}`)
  }
})

/** O helper de dados sintéticos fixa o viewport emulado da página; trocar de tamanho é trocar esse viewport (a janela do Electron acompanha a página). */
let paginaAtual: Page
async function tamanho(_app: ElectronApplication, w: number, h: number) {
  await paginaAtual.setViewportSize({ width: w, height: h })
  await new Promise((r) => setTimeout(r, 700))
}

const semRolagemHorizontal = async (page: Page, rotulo: string) => {
  const r = await page.evaluate(() => {
    const c = document.querySelector('.app-content__corpo') as HTMLElement
    return { sw: c.scrollWidth, cw: c.clientWidth, doc: document.documentElement.scrollWidth, iw: window.innerWidth }
  })
  expect(r.sw, `${rotulo}: corpo sem rolagem horizontal`).toBeLessThanOrEqual(r.cw)
  expect(r.doc, `${rotulo}: página sem rolagem horizontal`).toBeLessThanOrEqual(r.iw)
}

const largura = async (page: Page, testId: string) => (await page.getByTestId(testId).boundingBox())!.width

test('Painel: layout largo × vertical nos três módulos, em janelas de 1440 a 3440 px', async () => {
  test.setTimeout(300_000)
  const { app, page, erros } = await abrirAppComDadosSinteticos(dir)
  paginaAtual = page
  try {
    // ============================ HOME ============================
    await page.getByTestId('nav-home').click()
    const homeGrade = page.getByTestId('grade-home-visao-geral')
    for (const [w, h, faixa] of [[1440, 900, 'F3'], [1920, 1080, 'F4'], [2560, 1200, 'F5'], [3440, 1440, 'F6']] as const) {
      await tamanho(app, w, h)
      await expect(homeGrade).toHaveAttribute('data-faixa', faixa, { timeout: 20_000 })
      for (const id of ['home-decisoes', 'home-fluxo', 'home-composicao', 'insights-home', 'cobertura', 'tendencias']) {
        await expect(homeGrade.getByTestId(id)).toHaveCount(1)
        await expect(homeGrade.getByTestId(id)).toBeVisible()
      }
      if (faixa === 'F3') await expect(homeGrade.getByTestId('radar')).toBeHidden()
      else await expect(homeGrade.getByTestId('radar')).toBeVisible()
      await semRolagemHorizontal(page, `Home ${w}`)
    }
    await capturar(page, 'painel-home-3440')
    await page.getByTestId('botao-ocultar-valores').click()
    expect(await homeGrade.innerText()).not.toMatch(/R\$\s?\d/)
    await page.getByTestId('botao-ocultar-valores').click()

    // ============================ DESPESAS ============================
    await tamanho(app, 1440, 900)
    await page.getByTestId('nav-movimentacoes').click()
    await page.getByTestId('aba-financeiro').click()
    await expect(page.getByTestId('grade-despesas-resumo')).toHaveAttribute('data-faixa', 'F3', { timeout: 20_000 })
    await expect(page.getByTestId('insights-despesas')).toBeVisible()
    await expect(page.getByTestId('mapa-despesas')).toBeVisible()
    await expect(page.getByTestId('radar')).toBeHidden() // Radar só no layout largo
    //  (decisão do usuário em 05/11/2026): sem painel lateral, os destaques vêm DEPOIS dos números e da pizza — a primeira
    // dobra (Saídas < 500 px, despesas-ux.spec) volta a valer. Antes este teste exigia o contrário e os dois não passavam juntos.
    const yIns = (await page.getByTestId('insights-despesas').boundingBox())!.y
    const yKpi = (await page.getByTestId('financeiro-resumo').boundingBox())!.y
    const yCategoria = (await page.getByTestId('financeiro-despesas-categoria').boundingBox())!.y
    expect(yKpi).toBeLessThan(yIns)
    expect(yCategoria).toBeLessThan(yIns)
    await semRolagemHorizontal(page, 'Despesas 1440')

    await tamanho(app, 1920, 1080)
    await expect(page.getByTestId('grade-despesas-resumo')).toHaveAttribute('data-faixa', 'F4')
    await expect(page.getByTestId('insights-despesas')).toHaveCount(1)
    expect(await page.getByTestId('insights-despesas').evaluate((e) => !!e.closest('.grade-cartoes'))).toBe(true)
    for (const id of ['faixa-pendencias', 'financeiro-resumo', 'financeiro-despesas-categoria']) {
      await expect(page.getByTestId(id), `${id} preservado`).toBeVisible()
      expect(await page.getByTestId(id).evaluate((e) => !!e.closest('.grade-cartoes'))).toBe(id !== 'faixa-pendencias')
    }
    await expect(page.getByTestId('radar')).toBeVisible()
    await expect(page.getByTestId('mapa-despesas')).toBeVisible()
    await expect(page.getByTestId('mapa-despesas-nivel-filho')).toBeVisible()
    expect(await page.locator('[data-testid="mapa-despesas-area"] .recharts-treemap-depth-1 rect').count()).toBeGreaterThanOrEqual(1)
    await semRolagemHorizontal(page, 'Despesas 1920')
    await tamanho(app, 3440, 1440)
    await capturar(page, 'painel-despesas-3440')
    await semRolagemHorizontal(page, 'Despesas 3440')
    // o Mapa leva às movimentações do mês com a categoria (com "Voltar")
    await tamanho(app, 1920, 1080)
    await page.getByTestId('mapa-despesas-abrir-Transporte').dispatchEvent('click')
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
    await expect(page.getByTestId('insight-voltar')).toContainText('Despesas · Maio de 2026')
    await page.getByTestId('insight-voltar-botao').click()
    await expect(page.getByTestId('grade-despesas-resumo')).toBeVisible()

    // ============================ PATRIMÔNIO ============================
    await tamanho(app, 1440, 900)
    await page.getByTestId('nav-patrimonio').click()
    await expect(page.getByTestId('grade-patrimonio-visao-geral')).toHaveAttribute('data-faixa', 'F3', { timeout: 20_000 })
    await expect(page.getByTestId('mapa-patrimonio')).toBeVisible()
    await semRolagemHorizontal(page, 'Patrimônio 1440')

    for (const [w, h] of [[1920, 1080], [3440, 1440]] as const) {
      await tamanho(app, w, h)
      await expect(page.getByTestId('grade-patrimonio-visao-geral')).toHaveAttribute('data-faixa', w === 1920 ? 'F4' : 'F6')
      await expect(page.getByTestId('insights-patrimonio')).toHaveCount(1)
      expect(await page.getByTestId('insights-patrimonio').evaluate((e) => !!e.closest('.grade-cartoes'))).toBe(true)
      // a primeira dobra aprovada não muda: hero, anel da Composição e gráfico da Evolução visíveis
      const hero = (await page.getByTestId('patrimonio-principal').boundingBox())!
      expect(hero.y + hero.height, `hero na primeira dobra em ${w}×${h}`).toBeLessThanOrEqual(h)
      const anel = (await page.getByTestId('patrimonio-composicao').locator('.donut__grafico').first().boundingBox())!
      expect(anel.y + anel.height, `anel da Composição inteiro em ${w}×${h}`).toBeLessThanOrEqual(h)
      const grafico = (await page.getByTestId('evolucao-grafico').boundingBox())!
      expect(grafico.y + 120, `Evolução visível em ${w}×${h}`).toBeLessThanOrEqual(h)
      await expect(page.getByTestId('faixa-pendencias')).toBeVisible()
      await expect(page.getByTestId('mapa-patrimonio')).toBeVisible()
      await expect(page.getByTestId('informado-conferencia')).toContainText('conferência')
      await expect(page.getByTestId('cobertura-patrimonio')).toBeVisible()
      await semRolagemHorizontal(page, `Patrimônio ${w}`)
    }
    await capturar(page, 'painel-patrimonio-3440')

    expect(erros.filter((e) => !/Autofill|DevTools/i.test(e))).toEqual([])
  } finally {
    await app.close()
  }
})
