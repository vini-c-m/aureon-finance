import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Jornada no app REAL (Electron, banco DESCARTÁVEL, % SINTÉTICO): primeiro uso → senha do documento no momento → importar → Visão geral → Despesas
 * (Movimentações e Entradas e saídas) → Patrimônio → Pendências → Configurações. As capturas são feitas com "Ocultar valores" ligado e ficam em `test-results/jornada-realinhamento/` (não versionado).
 * Também prova o aceite de primeiro uso: da instalação limpa ao primeiro gráfico em poucas ações depois do PIN (aqui sem PIN, pois o banco é novo).
 */
const SAIDA = path.resolve(process.cwd(), 'test-results', 'jornada-realinhamento')
const CHAVE_OCULTAR = 'aureon:ocultarValores'
let dir: string
let app: ElectronApplication | undefined
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-jornada-'))
  mkdirSync(SAIDA, { recursive: true })
})
test.afterEach(async () => {
  // A preferência "Ocultar valores" fica no armazenamento do Electron, compartilhado entre specs: devolve ao padrão para não vazar para os outros E2E.
  try { await (await app?.firstWindow())?.evaluate((chave) => localStorage.removeItem(chave), CHAVE_OCULTAR) } catch { /* app já fechado */ }
  if (app) { await app.close(); app = undefined }
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* handle do SQLite */ }
})

async function foto(page: Page, nome: string) {
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(SAIDA, `${nome}.png`), fullPage: true })
}

/** O lote terminou com recusa por senha, então o aviso central aparece e bloqueia a tela; a pessoa escolhe "Cadastrar depois" e segue. */
async function adiarAviso(alvo: Page) {
  await alvo.getByTestId('aviso-protegidos-depois').click({ timeout: 30_000 })
  await expect(alvo.getByTestId('aviso-protegidos')).toHaveCount(0)
}

test('Electron real (sintético): primeiro uso até o primeiro gráfico, com as telas do realinhamento', async () => {
  test.setTimeout(240_000)
  const senha = randomBytes(24).toString('hex')
  const linhas = ['LOJA A', 'LOJA B', 'LOJA A', 'PADARIA C', 'LOJA D', 'LOJA B', 'LOJA E', 'CINEMA F'].map((descricao, i) => ({ ...LINHA_UNICA, descricao, valorReais: 40 + i * 17 }))
  const bytes = await construirFaturaC6Sintetica({ linhas })
  const arquivo = path.join(dir, 'fatura-sintetica.xlsx')
  writeFileSync(arquivo, new Uint8Array(officeCrypto.encrypt(Buffer.from(bytes), { password: senha })))

  app = await electron.launch({
    args: [path.resolve('dist-electron/main/index.js')],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'), LOCALAPPDATA: path.join(dir, 'local'), APPDATA: path.join(dir, 'roaming') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })

  // 1) Primeiro uso: um único passo.
  await expect(page.getByTestId('home-primeiro-passo')).toContainText('Adicione seu primeiro extrato ou fatura', { timeout: 20_000 })
  await page.getByTestId('botao-ocultar-valores').click()
  await foto(page, '01-visao-geral-vazia')

  // 2) Importar: sem senha cadastrada o app explica e leva a Configurações (a senha só é pedida quando o arquivo protegido chega).
  await page.getByTestId('home-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  const item = page.getByTestId('documento-item').filter({ hasText: 'fatura-sintetica.xlsx' }).last()
  await expect(item.getByTestId('documento-estado')).toContainText('credencial', { timeout: 30_000 })
  await adiarAviso(page)
  await foto(page, '02-documento-protegido-pede-senha')

  await page.getByTestId('documento-cadastrar-senha').click()
  await page.getByTestId('credencial-c6Fatura-input').fill(senha)
  await page.getByTestId('credencial-c6Fatura-salvar').click()
  await expect(page.getByTestId('credencial-c6Fatura-estado')).toHaveText('Cadastrada')
  await foto(page, '03-configuracoes-em-grupos')

  await expect(page.getByTestId('reprocessamento-importados')).toContainText('1 documento foi importado', { timeout: 30_000 }) // Sem reenviar
  await clicarNav(page, 'nav-adicionar-documentos')
  const item2 = page.getByTestId('documento-item').filter({ hasText: 'fatura-sintetica.xlsx' }).last()
  await expect(item2.getByTestId('documento-estado')).toContainText('Fatura de cartão C6', { timeout: 30_000 })
  await foto(page, '04-documento-organizado')

  // 3) Despesas e Entradas e saídas (o primeiro gráfico).
  await clicarNav(page, 'nav-movimentacoes')
  await foto(page, '05-despesas-movimentacoes')
  await clicarNav(page, 'nav-financeiro')
  await expect(page.getByTestId('financeiro-mes-atual')).toBeVisible({ timeout: 20_000 })
  await foto(page, '06-despesas-entradas-e-saidas')

  // 4) Patrimônio, Pendências, Visão geral.
  await clicarNav(page, 'nav-patrimonio')
  await foto(page, '07-patrimonio')
  await clicarNav(page, 'nav-pendencias')
  await foto(page, '08-pendencias')
  await clicarNav(page, 'nav-home')
  await expect(page.getByTestId('home-contextos')).toBeVisible({ timeout: 20_000 })
  await foto(page, '09-visao-geral-com-dados')
})
