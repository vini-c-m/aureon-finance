import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { irParaFinanceiro, clicarNav } from './helpers-navegacao.js'
import { ambienteClassificacao, classificarDespesasPelaUI } from './helpers-classificacao.js'

/**
 * Shell e consistência transversal, no Electron REAL (banco descartável, documentos SINTÉTICOS)
 * cabeçalho de altura fixa em todas as experiências, sem overflow horizontal em 1280×800 e 1440×900,
 * controle ÚNICO de privacidade (global) que oculta valores em todas as telas e persiste ao navegar,
 * e nomes completos das categorias do Financeiro. Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-shell-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const EXPERIENCIAS = ['home', 'financeiro', 'movimentacoes', 'patrimonio', 'performance', 'adicionar-documentos', 'pendencias', 'configuracoes'] as const

async function tamanho(app: ElectronApplication, w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [largura, altura]) => BrowserWindow.getAllWindows()[0]!.setContentSize(largura!, altura!), [w, h])
  await new Promise((r) => setTimeout(r, 300))
}

async function importar(page: Page, arquivo: string) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  await expect(page.getByTestId('documento-item').filter({ hasText: path.basename(arquivo) }).getByTestId('documento-estado')).toContainText(/organizado|Extrato|Carteira/i, { timeout: 30_000 })
}

test('Electron real: cabeçalho estável, sem overflow, privacidade global em todas as telas e categorias com nome completo', async () => {
  test.setTimeout(180_000)
  const conta = path.join(tempDir, 'conta.xlsx')
  const ativos = path.join(tempDir, 'ativos.xls')
  writeFileSync(
    conta,
    await construirBancoASintetico([
      ['02/03/2026', 'Restaurante sintético', 'Restaurante Exemplo', '1', '-185,50', 'Saída'],
      ['08/03/2026', 'Assinatura streaming', 'Streaming Exemplo', '2', '-39,90', 'Saída'],
      ['10/03/2026', 'Transferência recebida', 'Origem Exemplo', '3', '8.200,00', 'Entrada']
    ])
  )
  writeFileSync(ativos, construirAtivosSintetico())

  const app = await electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`], env: ambienteClassificacao(tempDir, path.join(tempDir, 'shell.db')) })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByTestId('nav-adicionar-documentos').click()
    await importar(page, conta)
    await importar(page, ativos)
    const declarar = page.locator('[data-testid^="declarar-competencia-"]').first()
    if (await declarar.count()) {
      await declarar.getByLabel('Ano do documento').selectOption('2026')
      await declarar.getByLabel('Mês do documento').selectOption('3')
      await declarar.getByRole('button', { name: 'Confirmar mês' }).click()
    }
    // Ambiente hermético (sem referências do projeto): as categorias comprovadas vêm de decisões da pessoa, tomadas pelo editor da lista.
    await classificarDespesasPelaUI(page, [['Restaurante sintético', 'Alimentação', 'Restaurantes'], ['Assinatura streaming', 'Lazer', 'Assinaturas']])

    for (const [w, h] of [[1280, 800], [1440, 900]] as const) {
      await tamanho(app, w, h)
      const alturas = new Set<number>()
      for (const id of EXPERIENCIAS) {
        await clicarNav(page, `nav-${id}`)
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await page.waitForTimeout(250)
        // Um único controle de privacidade, dentro do cabeçalho.
        await expect(page.getByTestId('botao-ocultar-valores')).toHaveCount(1)
        await expect(page.locator('header.app-header').getByTestId('botao-ocultar-valores')).toBeVisible()
        // Altura do cabeçalho idêntica em todas as experiências (com e sem CTA contextual).
        alturas.add(Math.round((await page.locator('header.app-header').boundingBox())!.height))
        // Sem overflow horizontal em nenhuma camada de rolagem do conteúdo.
        const sobra = await page.evaluate(() => {
          const corpo = document.querySelector('.app-content__corpo') as HTMLElement
          return { corpo: corpo.scrollWidth - corpo.clientWidth, doc: document.documentElement.scrollWidth - window.innerWidth }
        })
        expect(sobra.corpo, `${id} ${w}: overflow horizontal no conteúdo`).toBeLessThanOrEqual(0)
        expect(sobra.doc, `${id} ${w}: overflow horizontal na janela`).toBeLessThanOrEqual(0)
        // Cabeçalho e conteúdo compartilham a mesma margem esquerda; conteúdo não ultrapassa a coluna do shell.
        const geo = await page.evaluate(() => {
          const t = document.querySelector('.app-header h1')!.getBoundingClientRect().left
          const c = document.querySelector('.app-content__coluna')!.getBoundingClientRect()
          // Largura útil do corpo (sem o gutter) e teto próprio da coluna: telas de coluna única têm teto (--coluna-max); painéis largos declaram `max-width: none`.
          const corpo = document.querySelector('.app-content__corpo') as HTMLElement
          const cs = getComputedStyle(corpo)
          const util = corpo.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
          const teto = getComputedStyle(document.querySelector('.app-content__coluna')!).maxWidth
          return { titulo: t, coluna: c.left, largura: c.width, util, teto }
        })
        expect(Math.abs(geo.titulo - geo.coluna), `${id} ${w}: título desalinhado do conteúdo`).toBeLessThanOrEqual(1)
        // Com o Dock (trilho de 100px no lugar da barra de 200px) o conteúdo ganhou largura: a coluna nunca passa da área útil e, onde há teto, respeita o teto.
        expect(geo.largura, `${id} ${w}: coluna maior que a área útil`).toBeLessThanOrEqual(geo.util + 1)
        if (geo.teto !== 'none') expect(geo.largura, `${id} ${w}: coluna acima do teto (${geo.teto})`).toBeLessThanOrEqual(parseFloat(geo.teto) + 1)
      }
      expect([...alturas], `altura do cabeçalho em ${w}×${h}`).toHaveLength(1)
    }

    // Privacidade GLOBAL: um clique oculta em todas as telas; persiste ao navegar; nenhum valor monetário no texto visível.
    await tamanho(app, 1280, 800)
    await page.getByTestId('nav-home').click()
    await page.getByTestId('botao-ocultar-valores').click()
    await expect(page.getByTestId('botao-ocultar-valores')).toHaveAttribute('aria-pressed', 'true')
    const vazamentos: string[] = []
    for (const id of EXPERIENCIAS) {
      await clicarNav(page, `nav-${id}`)
      await page.waitForTimeout(400)
      await expect(page.getByTestId('botao-ocultar-valores')).toHaveAttribute('aria-pressed', 'true')
      const texto = await page.locator('.app-content__corpo').innerText()
      for (const linha of texto.split(/\r?\n/)) if (/R\$\s?-?\s?\d/.test(linha)) vazamentos.push(`${id}: ${linha.trim().slice(0, 90)}`)
    }
    expect(vazamentos, 'valor monetário visível com valores ocultos').toEqual([])
    await page.getByTestId('botao-ocultar-valores').click()
    await expect(page.getByTestId('botao-ocultar-valores')).toHaveAttribute('aria-pressed', 'false')

    // Nomes completos das categorias (sem truncar) no Financeiro.
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-despesas-categoria')).toBeVisible({ timeout: 15_000 })
    const nomes = page.locator('[data-testid^="financeiro-categoria-"] .donut__nome')
    expect(await nomes.count()).toBeGreaterThan(0)
    for (const nome of await nomes.all()) {
      expect((await nome.innerText()).trim().length, 'nome de categoria reduzido a 1–2 caracteres').toBeGreaterThan(2)
      expect(await nome.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
  } finally {
    await app.close()
  }
})
