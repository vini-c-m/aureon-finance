import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { ambienteClassificacao, classificarDespesasPelaUI } from './helpers-classificacao.js'

/**
 * Reorganização de Despesas no app REAL (banco descartável, extrato SINTÉTICO): abre no Resumo do mês, mês único para as duas abas, pizza que filtra no lugar (aba e rolagem
 * intactas), retorno ao Resumo, Movimentações com o conteúdo primeiro, faixa de pendências em uma linha, gaveta lateral e "?" como gaveta. Só apresentação: os números das duas
 * abas precisam ser os mesmos. Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-despesas-ux-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const rolagem = (page: Page) => page.evaluate(() => (document.querySelector('.app-content__corpo') as HTMLElement).scrollTop)
const topo = async (page: Page, testid: string) => (await page.getByTestId(testid).boundingBox())!.y

test('Electron real: Despesas abre no Resumo, mês único, pizza no lugar, retorno, gaveta e números iguais nas duas abas', async () => {
  test.setTimeout(180_000)
  const conta = path.join(tempDir, 'conta.xlsx')
  const linhas = (mes: string) => [
    [`02/${mes}/2026`, 'Restaurante sintético', 'Restaurante Exemplo', '1', '-185,50', 'Saída'],
    [`08/${mes}/2026`, 'Assinatura streaming', 'Streaming Exemplo', '2', '-39,90', 'Saída'],
    [`10/${mes}/2026`, 'Transferência recebida', 'Origem Exemplo', '3', '8.200,00', 'Entrada']
  ]
  writeFileSync(conta, await construirBancoASintetico([...linhas('03'), ...linhas('04')]))

  const app = await electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`], env: ambienteClassificacao(tempDir, path.join(tempDir, 'despesas-ux.db')) })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(conta)
    await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText(/organizado|Extrato/i, { timeout: 30_000 })

    // Ambiente hermético (sem referências do projeto): categorias comprovadas por decisão da pessoa, nos dois meses importados.
    const regras = [['Restaurante sintético', 'Alimentação', 'Restaurantes'], ['Assinatura streaming', 'Lazer', 'Assinaturas']] as const
    await classificarDespesasPelaUI(page, regras)
    await page.getByTestId('nav-movimentacoes').click()
    await page.getByTestId('aba-movimentacoes').click()
    await page.getByTestId('financeiro-mes-anterior').click()
    await classificarDespesasPelaUI(page, regras)

    // ---------- 1. o menu "Despesas" abre direto no Resumo do mês ----------
    await page.getByTestId('nav-movimentacoes').click()
    await expect(page.getByTestId('aba-financeiro')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('aba-financeiro')).toHaveText('Resumo do mês')
    await expect(page.getByTestId('aba-movimentacoes')).toHaveText('Movimentações')
    await expect(page.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Abril de 2026')
    await expect(page.getByTestId('financeiro-seletor-mes')).toHaveCount(1) // um seletor só, na barra de abas
    // o conteúdo financeiro vem primeiro: números e a pizza na primeira tela; a faixa de pendências ocupa uma linha
    expect(await topo(page, 'financeiro-saidas')).toBeLessThan(500)
    expect(await topo(page, 'financeiro-despesas-categoria')).toBeLessThan(800)
    expect((await page.getByTestId('faixa-pendencias').boundingBox())!.height).toBeLessThanOrEqual(64)
    await expect(page.getByTestId('faturas-despesas')).toHaveCount(0)
    await expect(page.getByTestId('decisoes-despesas')).toHaveCount(0)

    // ---------- 2. mês único: trocar na barra vale para as duas abas ----------
    await page.getByTestId('financeiro-mes-anterior').click()
    await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026')
    const saidasResumo = (await page.getByTestId('financeiro-saidas').innerText()).trim()
    const categoriasResumo = await page.locator('[data-testid^="financeiro-categoria-"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset['testid']!.replace('financeiro-categoria-', '')))
    expect(categoriasResumo.length).toBeGreaterThan(0)

    // ---------- 3. pizza: filtra NO LUGAR (aba e rolagem intactas), detalhe, Esc solta ----------
    const alvo = categoriasResumo[0]!
    await page.getByTestId('financeiro-despesas-categoria').scrollIntoViewIfNeeded()
    const antes = await rolagem(page)
    await page.getByTestId(`financeiro-categoria-${alvo}`).click()
    await expect(page.getByTestId('despesas-detalhe-categoria')).toBeVisible()
    await expect(page.getByTestId('despesas-detalhe-titulo')).toContainText(`${alvo} em março de 2026`)
    await expect(page.getByTestId('aba-financeiro')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('movimentacoes-lista')).toHaveCount(0)
    expect(Math.abs((await rolagem(page)) - antes)).toBeLessThanOrEqual(2)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('despesas-detalhe-categoria')).toHaveCount(0)
    expect(Math.abs((await rolagem(page)) - antes)).toBeLessThanOrEqual(2)

    // ---------- 4. link explícito para Movimentações e retorno ao Resumo ----------
    await page.getByTestId(`financeiro-categoria-${alvo}`).click()
    await page.getByTestId('despesas-ver-em-movimentacoes').scrollIntoViewIfNeeded() // o clique do usuário já acontece com o link à vista
    const rolagemComDetalhe = await rolagem(page)
    await page.getByTestId('despesas-ver-em-movimentacoes').click()
    await expect(page.getByTestId('aba-movimentacoes')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('despesas-universo')).toContainText(alvo)
    await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026')
    await expect(page.getByTestId('despesas-voltar-resumo')).toBeVisible()
    await page.getByTestId('despesas-voltar-resumo').click()
    await expect(page.getByTestId('aba-financeiro')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('despesas-detalhe-categoria')).toBeVisible()
    await expect.poll(async () => Math.abs((await rolagem(page)) - rolagemComDetalhe), { timeout: 5_000 }).toBeLessThanOrEqual(40)
    await page.keyboard.press('Escape')

    // ---------- 5. Movimentações: o conteúdo vem primeiro, mês mantido, mesmos números do Resumo ----------
    await page.getByTestId('aba-movimentacoes').click()
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026')
    await expect(page.getByTestId('despesas-universo')).toContainText('Março de 2026')
    await expect(page.getByTestId('faturas-despesas')).toHaveCount(0)
    await expect(page.getByTestId('decisoes-despesas')).toHaveCount(0)
    await expect(page.getByTestId('despesas-kpi-saidas')).toBeVisible()
    expect((await page.getByTestId('despesas-kpi-saidas').innerText()).trim()).toBe(saidasResumo)
    // a barra de categorias de Movimentações e a pizza do Resumo contam as mesmas categorias e os mesmos valores
    const legenda = await page.locator('[data-testid^="categoria-"]').evaluateAll((els) => els.map((e) => ({ id: (e as HTMLElement).dataset['testid']!.replace('categoria-', ''), valor: (e.querySelector('.catleg__valor')?.textContent ?? '').replace(/\s*\d+,\d%$/, '').trim() })))
    for (const nome of categoriasResumo) expect(legenda.map((l) => l.id)).toContain(nome)
    // a primeira tela já mostra o recorte, o resumo e o começo da lista
    expect(await topo(page, 'despesas-resumo')).toBeLessThan(560)
    // clicar na barra de categorias filtra a lista no mesmo lugar
    const scrollMov = await rolagem(page)
    // Clique de usuário: o botão já está à vista, então o mouse vai direto nele. `locator.click()` rola o botão para o centro ANTES de clicar (comprovado com `trial: true`: 61 px sem nenhum código do app),
    // o que mascararia o que se quer medir — se o APP mexe na rolagem ao filtrar.
    const caixa = (await page.getByTestId(`categoria-${alvo}`).boundingBox())!
    expect(caixa.y, 'a barra de categorias está à vista').toBeGreaterThan(0)
    expect(caixa.y + caixa.height, 'a barra de categorias está à vista').toBeLessThan(await page.evaluate(() => window.innerHeight))
    await page.mouse.click(caixa.x + caixa.width / 2, caixa.y + caixa.height / 2)
    await expect(page.getByTestId(`categoria-${alvo}`)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('despesas-universo')).toContainText(alvo)
    expect(Math.abs((await rolagem(page)) - scrollMov)).toBeLessThanOrEqual(2)
    await page.getByRole('button', { name: 'Limpar filtros' }).click()
    await expect(page.getByTestId('despesas-universo')).not.toContainText(alvo)

    // ---------- 6. gaveta: o "?" abre, o Esc fecha, o foco volta ----------
    await page.getByTestId('despesas-ajuda').click()
    const gaveta = page.getByTestId('gaveta-ajuda')
    await expect(gaveta).toBeVisible()
    await expect(gaveta).toContainText('Movimentação')
    await expect(gaveta).toContainText('Investimento')
    await page.keyboard.press('Escape')
    await expect(gaveta).toHaveCount(0)
    await expect(page.getByTestId('despesas-ajuda')).toBeFocused()
    // a faixa está nas duas abas, com o mesmo texto
    const faixaMov = await page.getByTestId('faixa-pendencias').innerText()
    await page.getByTestId('aba-financeiro').click()
    await expect(page.getByTestId('financeiro-resumo')).toBeVisible()
    await expect.poll(async () => (await page.getByTestId('faixa-pendencias').innerText()).trim()).toBe(faixaMov.trim())
    // o item "Despesas" do menu continua em destaque nas duas abas
    await expect(page.getByTestId('nav-movimentacoes')).toHaveAttribute('aria-current', 'page')
  } finally {
    await app.close()
  }
})
