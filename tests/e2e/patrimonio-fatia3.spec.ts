import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirBtgSintetico, CONTA_SINTETICA_A } from '../unit/ingestion/btg/fixtures.js'
import { construirXpPosicaoSintetico } from '../unit/ingestion/xp-posicao/fixtures.js'
import { abrirSecoesPatrimonio, irParaCarteira, irParaPatrimonio, irParaProventos } from './helpers-patrimonio.js'

/**
 *  No Electron REAL (banco descartável, documentos SINTÉTICOS): Patrimônio com patrimônio informado (fonte Ativos) +
 * composição interativa, posições, fontes separadas (BTG/XP nunca somadas) e leituras relacionadas rebaixadas.
 * Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-pat3-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

async function tamanho(app: ElectronApplication, w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [largura, altura]) => BrowserWindow.getAllWindows()[0]!.setContentSize(largura!, altura!), [w, h])
  await new Promise((r) => setTimeout(r, 300))
}

test('Electron real: patrimônio informado (Ativos), composição, posições, fontes separadas e privacidade', async () => {
  test.setTimeout(150_000)
  const ativos = path.join(tempDir, 'ativos.xls')
  const btg = path.join(tempDir, 'btg.xlsx')
  const xp = path.join(tempDir, 'xp.xlsx')
  writeFileSync(ativos, construirAtivosSintetico())
  writeFileSync(
    btg,
    await construirBtgSintetico({
      capa: { banco: 'BANCO SINTETICO A', agencia: CONTA_SINTETICA_A.agencia, conta: CONTA_SINTETICA_A.conta, periodoInicio: '01/04/26', periodoFim: '30/04/26', emitidoEm: '05/05/26 09:00' },
      incluirPosicao: true
    })
  )
  writeFileSync(xp, await construirXpPosicaoSintetico())

  const app = await electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(tempDir, 'pat3.db') } })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByTestId('nav-adicionar-documentos').click()
    for (const arquivo of [ativos, btg, xp]) {
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Selecionar documentos' }).click()
      await (await chooser).setFiles(arquivo)
      await expect(page.getByTestId('documento-item').filter({ hasText: path.basename(arquivo) }).getByTestId('documento-estado')).toContainText(/organizado/i, { timeout: 40_000 })
    }

    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await expect(page.getByTestId('faixa-pendencias')).toBeVisible({ timeout: 15_000 })

    // Sem competência para o "Ativos": o patrimônio informado é INDISPONÍVEL e o Aureon oferece declarar (nunca inventa o mês).
    // O mês não informado vive na faixa de pendências e abre na gaveta lateral.
    if (await page.getByTestId('faixa-precisa').count()) {
      await page.getByTestId('faixa-precisa').click()
      const pendente = page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').first()
      await pendente.waitFor({ timeout: 15_000 })
      await pendente.getByLabel('Ano do documento').selectOption('2026')
      await pendente.getByLabel('Mês do documento').selectOption('4')
      await pendente.getByRole('button', { name: 'Confirmar mês' }).click()
      await expect(page.getByTestId('gaveta-competencia-vazia')).toBeVisible({ timeout: 15_000 })
      await page.keyboard.press('Escape')
    }
    await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toBeVisible({ timeout: 15_000 })

    // 1–3: patrimônio informado + origem + composição (fonte Ativos), na primeira dobra
    for (const [w, h] of [[1280, 800], [1440, 900]] as const) {
      await tamanho(app, w, h)
      const caixa = (await page.getByTestId('patrimonio-principal').boundingBox())!
      expect(caixa.y + caixa.height, `patrimônio informado + composição na primeira dobra em ${w}×${h}`).toBeLessThanOrEqual(h)
      const sobra = await page.evaluate(() => ({ corpo: (document.querySelector('.app-content__corpo') as HTMLElement).scrollWidth - (document.querySelector('.app-content__corpo') as HTMLElement).clientWidth, doc: document.documentElement.scrollWidth - window.innerWidth }))
      expect(sobra.corpo, `overflow horizontal ${w}`).toBeLessThanOrEqual(0)
      expect(sobra.doc, `overflow horizontal da janela ${w}`).toBeLessThanOrEqual(0)
    }
    await tamanho(app, 1280, 800)
    await expect(page.getByTestId('patrimonio-principal-origem')).toContainText('Ativos')
    await expect(page.getByTestId('resumo-carteira-patrimonio-total-cobertura-nao-verificada')).toContainText('não é verificável')
    await expect(page.getByTestId('patrimonio-composicao')).toBeVisible()
    await expect(page.getByTestId('patrimonio-composicao').locator('.donut__fatia, .donut__grafico canvas').first()).toBeVisible()
    // não existem mais: treemap, "Maiores posições", insights, composição por classe misturando fontes
    for (const id of ['patrimonio-treemap', 'patrimonio-maiores-posicoes', 'patrimonio-insights']) await expect(page.getByTestId(id)).toHaveCount(0)
    // composição interativa
    const primeiro = page.getByTestId('patrimonio-composicao-legenda').locator('button').first()
    await primeiro.hover()
    await expect(page.getByTestId('patrimonio-composicao-centro')).not.toContainText('Total')
    await primeiro.click()
    await expect(primeiro).toHaveAttribute('aria-pressed', 'true')

    // 5: fontes separadas (Visão geral) — BTG com o próprio total, nunca somada ao patrimônio informado
    await expect(page.getByTestId('resumo-carteira-fonte-BTG-total')).toBeVisible()
    await expect(page.getByTestId('resumo-carteira-fonte-Ativos')).toContainText('Base do patrimônio informado')
    await expect(page.getByTestId('resumo-carteira-fonte-BTG')).toContainText('Fonte separada')
    // privacidade global na Visão geral: nenhum valor monetário
    await page.getByTestId('botao-ocultar-valores').click()
    await primeiro.hover()
    const textoGeral = await page.locator('.app-content__corpo').innerText()
    expect(textoGeral.split(/\r?\n/).filter((l) => /R\$\s?-?\s?\d/.test(l)), 'valor monetário visível com valores ocultos (Visão geral)').toEqual([])
    await page.getByTestId('botao-ocultar-valores').click()

    // 4: Carteira — posições; a soma das posições é um número separado e rotulado (nunca "patrimônio")
    await irParaCarteira(page)
    await expect(page.getByTestId('patrimonio-resumo')).toContainText('não consolidada') // Rótulo
    await expect(page.getByTestId('patrimonio-total-pendente')).toContainText('Consolidação pendente')
    await expect(page.getByTestId('posicoes-lista').locator('li').first()).toBeVisible()

    // 6: proventos e resultado têm aba própria, fora do patrimônio (não aparecem na Carteira)
    await expect(page.getByTestId('meus-proventos')).toHaveCount(0)
    await irParaProventos(page)
    await expect(page.getByTestId('proventos-resultado')).toBeVisible()
    await irParaCarteira(page)
    // privacidade global: nenhum valor monetário na Carteira
    await page.getByTestId('botao-ocultar-valores').click()
    const texto = await page.locator('.app-content__corpo').innerText()
    const vazamentos = texto.split(/\r?\n/).filter((l) => /R\$\s?-?\s?\d/.test(l))
    expect(vazamentos, 'valor monetário visível com valores ocultos').toEqual([])
    const html = await page.locator('.app-content__corpo').innerHTML()
    expect(html).not.toMatch(/(aria-label|title)="[^"]*R\$\s?-?\d/)
    await page.getByTestId('botao-ocultar-valores').click()
  } finally {
    await app.close()
  }
})
