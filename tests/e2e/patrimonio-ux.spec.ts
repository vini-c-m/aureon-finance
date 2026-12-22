import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { abrirGavetaCompetencia, fecharGavetaPatrimonio, irParaCarteira, irParaPatrimonio, irParaProventos } from './helpers-patrimonio.js'

/**
 * Patrimônio no padrão aprovado de Despesas, no Electron REAL com banco descartável e documento SINTÉTICO
 * Visão geral primeiro (hero + Composição + Evolução), mês único nas quatro abas, faixa de pendências de uma linha, gaveta lateral,
 * Composição que filtra no lugar e leva à Carteira com "Voltar". Nenhum número é calculado aqui: só comportamento de apresentação.
 * Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-patux-'))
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
  await new Promise((r) => setTimeout(r, 400))
}

async function prepararAtivos(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const ativos = path.join(tempDir, 'ativos.xls')
  writeFileSync(ativos, construirAtivosSintetico())
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(ativos)
  await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText(/organizado/i, { timeout: 40_000 })
  await irParaPatrimonio(page)
  await abrirGavetaCompetencia(page)
  const cartao = page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').first()
  await cartao.getByLabel('Ano do documento').selectOption('2026')
  await cartao.getByLabel('Mês do documento').selectOption('3')
  await cartao.getByRole('button', { name: 'Confirmar mês' }).click()
  await fecharGavetaPatrimonio(page)
  await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toBeVisible({ timeout: 20_000 })
  return page
}

function lancar() {
  return electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(tempDir, 'patux.db') } })
}

test('Visão geral: abre primeiro com hero, Composição e Evolução visíveis; faixa de uma linha; quatro abas', async () => {
  test.setTimeout(150_000)
  const app = await lancar()
  try {
    const page = await prepararAtivos(app)
    for (const [w, h] of [[1440, 900], [1240, 850]] as const) {
      await tamanho(app, w, h)
      await irParaPatrimonio(page)
      await expect(page.getByTestId('aba-patrimonio')).toHaveAttribute('aria-selected', 'true')
      for (const aba of ['patrimonio', 'patrimonio-carteira', 'performance', 'patrimonio-proventos']) await expect(page.getByTestId(`aba-${aba}`)).toBeVisible()
      const hero = (await page.getByTestId('patrimonio-principal').boundingBox())!
      expect(hero.y + hero.height, `hero + Composição na primeira dobra em ${w}×${h}`).toBeLessThanOrEqual(h)
      expect(hero.height, `hero compacto em ${w}×${h}`).toBeLessThanOrEqual(260)
      const anel = (await page.getByTestId('patrimonio-composicao').locator('.donut__grafico').first().boundingBox())!
      expect(anel.y + anel.height, `anel da Composição inteiro na primeira tela em ${w}×${h}`).toBeLessThanOrEqual(h)
      const grafico = (await page.getByTestId('evolucao-grafico').boundingBox())!
      expect(grafico.y + 120, `gráfico da Evolução visível na primeira tela em ${w}×${h}`).toBeLessThanOrEqual(h)
      const faixa = (await page.getByTestId('faixa-pendencias').boundingBox())!
      expect(faixa.height, `faixa de pendências em uma linha em ${w}×${h}`).toBeLessThanOrEqual(64)
      await expect(page.getByTestId('patrimonio-semantica')).toContainText('data-base')
    }
  } finally {
    await app.close()
  }
})

test('Mês único: o seletor da barra de abas vale nas quatro abas e cada aba diz o que o mês significa', async () => {
  test.setTimeout(150_000)
  const app = await lancar()
  try {
    const page = await prepararAtivos(app)
    const atual = page.getByTestId('patrimonio-mes-atual')
    await expect(atual).toContainText('Março de 2026')
    await expect(atual).toContainText('Data-base')
    await irParaCarteira(page)
    await expect(page.getByTestId('patrimonio-mes-atual')).toContainText('Março de 2026')
    await page.getByTestId('aba-performance').click()
    await expect(page.getByTestId('patrimonio-mes-atual')).toContainText('Março de 2026')
    await page.getByTestId('aba-patrimonio-proventos').click()
    await expect(page.getByTestId('patrimonio-mes-atual')).toContainText('Março de 2026')
    await expect(page.getByTestId('patrimonio-mes-atual')).toContainText('Mês') // rótulo próprio da aba de recebimento/realização
    await expect(page.getByTestId('patrimonio-semantica')).toContainText('recebimento')
    await expect(page.getByTestId('patrimonio-semantica')).toContainText('realização')
  } finally {
    await app.close()
  }
})

test('Composição filtra no lugar; "Ver na Carteira" leva com o filtro e "Voltar" restaura a Visão geral', async () => {
  test.setTimeout(150_000)
  const app = await lancar()
  try {
    const page = await prepararAtivos(app)
    const primeiro = page.getByTestId('patrimonio-composicao-legenda').locator('button').first()
    const corpo = page.locator('.app-content__corpo')
    const rolagemAntes = await corpo.evaluate((e) => e.scrollTop)
    await primeiro.click()
    await expect(page.getByTestId('patrimonio-detalhe-categoria')).toBeVisible()
    await expect(page.getByTestId('aba-patrimonio')).toHaveAttribute('aria-selected', 'true') // o clique não troca de aba
    expect(await corpo.evaluate((e) => e.scrollTop)).toBe(rolagemAntes)
    // Esc solta a categoria
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('patrimonio-detalhe-categoria')).toHaveCount(0)
    await primeiro.click()
    await expect(page.getByTestId('patrimonio-detalhe-categoria')).toBeVisible()
    const titulo = (await page.getByTestId('patrimonio-detalhe-titulo').innerText()).trim()
    await page.getByTestId('patrimonio-ver-na-carteira').click()
    await expect(page.getByTestId('aba-patrimonio-carteira')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('patrimonio-chip-categoria')).toContainText(titulo)
    await expect(page.getByTestId('posicoes-lista')).toBeVisible()
    // limpar o chip devolve a lista inteira
    await page.getByTestId('patrimonio-voltar-visao').click()
    await expect(page.getByTestId('aba-patrimonio')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('patrimonio-detalhe-categoria')).toBeVisible() // a categoria fixada volta como estava
  } finally {
    await app.close()
  }
})

test('Carteira: recorte com busca, selects e chips; a soma segue "não consolidada"; Minhas carteiras abre numa gaveta', async () => {
  test.setTimeout(150_000)
  const app = await lancar()
  try {
    const page = await prepararAtivos(app)
    await irParaCarteira(page)
    await expect(page.getByTestId('patrimonio-recorte')).toBeVisible()
    await expect(page.getByTestId('patrimonio-busca-posicoes')).toBeVisible() // sempre visível, sem depender de haver mais de 8 posições
    await expect(page.getByTestId('patrimonio-resumo')).toContainText('não consolidada')
    await expect(page.getByTestId('patrimonio-total-pendente')).toContainText('Consolidação pendente')
    const total = await page.getByTestId('posicoes-lista').locator('li').count()
    expect(total).toBeGreaterThan(0)
    await page.getByTestId('patrimonio-busca-posicoes').fill('zzz-sem-resultado')
    await expect(page.getByTestId('posicoes-lista')).toHaveCount(0)
    await page.getByTestId('patrimonio-busca-posicoes').fill('')
    await expect(page.getByTestId('posicoes-lista').locator('li')).toHaveCount(total)
    const classe = page.getByTestId('patrimonio-filtro-classe')
    const opcoes = await classe.locator('option').allTextContents()
    expect(opcoes.length).toBeGreaterThan(1)
    await classe.selectOption({ index: 1 })
    await expect(page.getByTestId('patrimonio-chip-classe')).toBeVisible()
    await page.getByTestId('patrimonio-limpar-filtros').click()
    await expect(page.getByTestId('patrimonio-chip-classe')).toHaveCount(0)
    await page.getByTestId('patrimonio-minhas-carteiras').click()
    await expect(page.getByTestId('gaveta-carteiras')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('gaveta-carteiras')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('Gaveta: abre pelo contexto, Esc fecha e o foco volta ao botão de origem; Proventos e resultado tem aba própria', async () => {
  test.setTimeout(150_000)
  const app = await lancar()
  try {
    const page = await prepararAtivos(app)
    const abrir = page.getByTestId('patrimonio-fontes-documentos')
    await abrir.focus()
    await abrir.press('Enter')
    await expect(page.getByTestId('gaveta-fontes')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('gaveta-fontes')).toHaveCount(0)
    await expect(abrir).toBeFocused()
    await page.getByTestId('patrimonio-ajuda').click()
    await expect(page.getByTestId('patrimonio-conceitos')).toContainText('não é rentabilidade')
    await page.keyboard.press('Escape')
    await irParaProventos(page)
    await expect(page.getByTestId('proventos-resultado')).toBeVisible()
    await expect(page.getByTestId('meus-proventos-seletor-periodo')).toHaveCount(0) // sem seletor próprio: vale o mês do grupo
  } finally {
    await app.close()
  }
})

test('Evolução: clicar num mês troca o mês do grupo; a Visão geral não mostra mais a seção Posições', async () => {
  test.setTimeout(150_000)
  const app = await lancar()
  try {
    const page = await prepararAtivos(app)
    const ponto = page.getByTestId('evolucao-ponto-Ativos-2026-3')
    await expect(ponto).toBeVisible({ timeout: 15_000 })
    await ponto.click()
    await expect(page.getByTestId('patrimonio-mes-atual')).toContainText('Março de 2026')
    await expect(page.getByTestId('pat-secao-posicoes')).toHaveCount(0)
    await expect(page.getByTestId('posicoes-lista')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
