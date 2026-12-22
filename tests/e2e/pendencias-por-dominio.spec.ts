import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'
import { irParaPatrimonio } from './helpers-patrimonio.js'
import { abrirPendencia, fecharDetalhePendencia } from './helpers-pendencias.js'

/**
 *  No aplicativo REAL (Electron, banco/perfil/LOCALAPPDATA descartáveis, fatura 100% sintética): as decisões de Despesas vivem em Despesas
 * (e só lá), a navegação lateral não lista mais Pendências, a visão transversal segue no cabeçalho (e na Home), e "Revisar depois" persiste
 * sem resolver a pendência nem alterar nenhum total.
 */
let pasta: string
test.beforeEach(() => { pasta = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-pend-dominio-')) })
test.afterEach(() => {
  try { rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ }
})

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string | undefined> = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(pasta, 'a.db'), AUREON_SEM_CONFIG_PROJETO: 'true', APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'inexistente.json') }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env })
  const info = await app.evaluate(({ app: a }) => ({ userData: a.getPath('userData'), db: process.env['AUREON_DISPOSABLE_DB_PATH'], local: process.env['LOCALAPPDATA'] }))
  const raiz = path.resolve(pasta).toLowerCase() + path.sep
  for (const [k, v] of Object.entries(info)) expect(`${k}:${(path.resolve(v ?? '/fora').toLowerCase() + path.sep).startsWith(raiz)}`).toBe(`${k}:true`)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

test('decisões de Despesas em Despesas; Pendências fora do menu lateral e no cabeçalho; "Revisar depois" persistente e sem efeito nos totais', async () => {
  test.setTimeout(240_000)
  writeFileSync(path.join(pasta, 'master-retida.pdf'), construirFaturaSantanderRevisao({ valorLojaDois: '25,00' }))
  let sessao = await abrir()
  try {
    let { page } = sessao
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(path.join(pasta, 'master-retida.pdf'))
    const item = page.getByTestId('documento-item').filter({ hasText: 'master-retida.pdf' }).last()
    await expect(item.getByTestId('documento-estado')).not.toHaveText(/Aguardando|Organizando/, { timeout: 40_000 })
    const homeAntes = await page.evaluate(() => window.aureon.home.resumo())

    // 1) F13: Pendências é item do menu lateral (imagem aprovada), com o selo; o cabeçalho não tem mais o botão
    const menu = page.getByRole('navigation', { name: 'Navegação principal' })
    await expect(menu.getByRole('button', { name: /Pendências/ })).toHaveCount(1)
    await expect(page.locator('.app-header').getByTestId('nav-pendencias')).toHaveCount(0)
    // A revisão das linhas incertas é "para conferir": o selo (só o nível "precisa de você") não a conta
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0)

    // 2) a decisão de Despesas aparece em Despesas (e não em Patrimônio); o selo do cabeçalho conta a mesma decisão
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    // a faixa de uma linha anuncia a revisão ("para conferir"); o clique abre a gaveta com a MESMA seção de Pendências, sem sair de Despesas
    await expect(page.getByTestId('decisoes-despesas')).toHaveCount(0)
    await expect(page.getByTestId('faixa-calma')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('faixa-santander').click()
    const emDespesas = page.getByTestId('gaveta-pendencias').getByTestId('decisoes-despesas')
    await expect(emDespesas).toBeVisible({ timeout: 20_000 })
    await expect(emDespesas.getByTestId('pendencias-revisao-santander')).toBeVisible()
    await expect(emDespesas.getByTestId('pendencias-cabecalho')).toContainText('em Despesas')
    await page.screenshot({ path: test.info().outputPath('despesas-decisoes.png'), fullPage: true })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('gaveta-pendencias')).toHaveCount(0)
    await irParaPatrimonio(page)
    await expect(page.getByTestId('pendencias-revisao-santander')).toHaveCount(0)
    await expect(page.getByTestId('faixa-calma')).toContainText('Nenhuma decisão precisa de você em Patrimônio', { timeout: 20_000 })

    // 3) a visão transversal (cabeçalho) mostra a mesma decisão
    await abrirPendencia(page, 'revisaoSantander')
    await expect(page.getByTestId('pendencias-revisao-santander')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('pendencias-cabecalho')).toContainText('Nenhuma decisão precisa de você agora')
    await expect(page.getByTestId('pc-cartao-revisaoSantander')).toContainText('1 fatura Santander tem linhas incertas para conferir')

    // 4) "Revisar depois": persiste, não resolve e não muda total algum; a Home avisa uma vez por sessão
    const botao = page.locator('[data-testid^="pendencia-revisao-santander-depois-"]').first()
    await botao.click()
    await expect(page.locator('[data-testid$="-adiada"]').first()).toBeVisible({ timeout: 10_000 })
    expect(await page.evaluate(() => window.aureon.home.resumo())).toMatchObject({ saidasValor: homeAntes.saidasValor, movimentacoesConfirmadas: homeAntes.movimentacoesConfirmadas })
    await expect(page.getByTestId('pc-cartao-revisaoSantander')).toContainText('Para conferir') // continua pendente
    await fecharDetalhePendencia(page)
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-revisar-depois')).toContainText('1 decisão para revisar depois', { timeout: 15_000 })
    await page.screenshot({ path: test.info().outputPath('home-revisar-depois.png'), fullPage: true })
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-revisar-depois')).toHaveCount(0) // uma vez por sessão

    // 5) reinício: o adiamento sobrevive e o aviso volta na nova sessão
    await sessao.app.close()
    sessao = await abrir()
    page = sessao.page
    await expect(page.getByTestId('home-revisar-depois')).toContainText('1 decisão para revisar depois', { timeout: 30_000 })
    await page.getByTestId('home-revisar-depois-abrir').click()
    await abrirPendencia(page, 'revisaoSantander', { navegar: false })
    await expect(page.getByRole('button', { name: 'Retomar agora' })).toBeVisible()
    await fecharDetalhePendencia(page)

    // 6) excluir a fatura retida em Despesas: a pendência some e o selo zera na hora, sem mudar de tela
    await page.getByTestId('nav-adicionar-documentos').click() // as faturas importadas moram em Documentos
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0) // A revisão de linhas incertas não conta no selo
    await page.getByTestId('docs-aba-faturas').click()
    await page.getByTestId('fatura-excluir').click()
    await page.getByTestId('excluir-confirmar').check()
    await page.getByTestId('excluir-executar').click()
    await expect(page.getByTestId('excluir-fatura-resultado')).toContainText('Fatura excluída', { timeout: 30_000 })
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0, { timeout: 15_000 })
    // a pendência resolvida some da faixa de Despesas (nada "para conferir" sobrou); a faixa fica calma
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await expect(page.getByTestId('faixa-calma')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('faixa-santander')).toHaveCount(0)
  } finally {
    await sessao.app.close().catch(() => undefined)
  }
})
