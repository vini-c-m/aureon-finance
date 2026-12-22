import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { ARIAL_DISPONIVEL, construirFaturaItauRasterSintetica } from '../unit/ingestion/itau-ocr/pdf-raster-sintetico.js'
import { abrirPendencia, aguardarEAbrirPendencia, fecharDetalhePendencia } from './helpers-pendencias.js'

/**
 *  No Electron REAL: OCR iniciado → processo encerrado À FORÇA no meio → reabertura → o documento NÃO some (aviso em Pendências e em
 * Adicionar documentos, selo no menu) → Retomar leitura (cópia cifrada) → revisão pendente → reinício preserva → reenvio do mesmo arquivo
 * não duplica → descartar. PDF raster 100% sintético; banco, perfil e LOCALAPPDATA descartáveis.
 */
test.skip(!ARIAL_DISPONIVEL, 'fonte Arial do sistema indisponível — a fixture raster sintética não pode ser gerada (skip explícito)')

let tempDir: string
test.beforeEach(() => { tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-p102-')); mkdirSync(path.join(tempDir, 'dados')) })
test.afterEach(() => { try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* temporário */ } })

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const dbPath = () => path.join(tempDir, 'dados', 'p102.db')

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}
const consultar = <T>(sql: string): T[] => { const d = new Database(dbPath(), { readonly: true }); try { return d.prepare(sql).all() as T[] } finally { d.close() } }
const contar = (tabela: string, onde = '1=1') => consultar<{ c: number }>(`SELECT COUNT(*) c FROM ${tabela} WHERE ${onde}`)[0]!.c

async function importar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
}

test('OCR interrompido por encerramento forçado: aviso, retomada pela interface, revisão preservada, reenvio sem duplicar e descarte', async () => {
  test.setTimeout(900_000)
  const pdf = path.join(tempDir, 'Visa Azul sintetica.pdf')
  writeFileSync(pdf, construirFaturaItauRasterSintetica())

  // 0) Perfil já usado uma vez (o Chromium persiste a chave do cofre do SO ao encerrar normalmente): sem isto, uma queda nos primeiros
  //    segundos do PRIMEIRO uso deixaria a cópia cifrada ilegível e o app cairia — corretamente — em "reenvie o arquivo".
  const aquecimento = await abrir()
  await aquecimento.page.waitForTimeout(1500)
  await aquecimento.app.close()

  // 1) Inicia o OCR e encerra o processo à força enquanto ele ainda roda (queda de energia/encerramento abrupto).
  let { app, page } = await abrir()
  await importar(page, pdf)
  await expect.poll(() => (existsSync(dbPath()) ? contar('ocr_processamento_pendente', "estado = 'em-andamento'") : 0), { timeout: 60_000 }).toBe(1)
  expect(contar('ocr_documento')).toBe(0) // o OCR ainda não terminou
  app.process().kill()
  await new Promise((r) => setTimeout(r, 1500))

  // 2) Reabre: nada desapareceu — o documento aparece como interrompido, com aviso em três lugares.
  ;({ app, page } = await abrir())
  try {
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1', { timeout: 20_000 })
    await abrirPendencia(page, 'ocrInterrompido')
    const secao = page.getByTestId('ocr-interrompidos')
    await expect(secao).toBeVisible()
    await expect(page.getByTestId('ocr-interrompidos-cabecalho')).toContainText('1 fatura não terminou a leitura OCR')
    await expect(secao).toContainText('Visa Azul sintetica.pdf')
    await expect(secao).toContainText('Nada foi importado desses documentos e nada foi perdido')
    await expect(page.getByTestId('pendencias-tudo-certo')).toHaveCount(0)
    await fecharDetalhePendencia(page)
    await page.getByTestId('nav-adicionar-documentos').click()
    await expect(page.getByTestId('ocr-interrompidos')).toBeVisible()
    expect(contar('ocr_processamento_pendente', "estado = 'interrompido' AND tem_copia = 1")).toBe(1)
    expect(contar('entidade_definitiva')).toBe(0) // nenhum fato sem revisão humana

    // 3) Retoma a leitura pelo botão (sem reenviar o arquivo) e acompanha até a revisão ficar pendente.
    await page.getByRole('button', { name: 'Retomar leitura' }).click()
    await page.waitForTimeout(3000)
    expect(await page.getByTestId('ocr-interrompidos-aviso').textContent({ timeout: 1000 }).catch(() => null), 'aviso de recusa da retomada').toBeNull()
    await expect(page.getByTestId('ocr-interrompidos')).toContainText('Leitura em andamento', { timeout: 20_000 })
    await aguardarEAbrirPendencia(page, 'ocr', 360_000)
    await expect(page.getByTestId('pendencias-ocr')).toBeVisible()
    await expect(page.getByTestId('pendencias-ocr')).toContainText('Visa Azul sintetica.pdf')
    await expect(page.getByTestId('ocr-interrompidos')).toHaveCount(0)
    expect(contar('ocr_processamento_pendente')).toBe(0)
    expect(contar('ocr_documento')).toBe(1)
    expect(contar('ocr_linha', "secao = 'lancamentos-atuais'")).toBe(5)
    expect(contar('entidade_definitiva')).toBe(0)
  } finally { await app.close() }

  // 4) Reinício: a revisão pendente continua; reenviar o MESMO arquivo não duplica nada.
  ;({ app, page } = await abrir())
  try {
    await abrirPendencia(page, 'ocr')
    await expect(page.getByTestId('pendencias-ocr')).toBeVisible()
    await expect(page.getByTestId('ocr-interrompidos')).toHaveCount(0)
    await importar(page, pdf)
    await expect(page.getByTestId('documento-item').first()).toContainText(/revis/i, { timeout: 30_000 })
    expect(contar('ocr_documento')).toBe(1)
    expect(contar('ocr_linha', "secao = 'lancamentos-atuais'")).toBe(5)
    expect(contar('documento_fisico')).toBe(1)
  } finally { await app.close() }
})

test('Descartar um OCR interrompido remove marcador e cópia cifrada sem tocar em nenhum fato', async () => {
  test.setTimeout(240_000)
  const pdf = path.join(tempDir, 'Fatura descartavel.pdf')
  writeFileSync(pdf, construirFaturaItauRasterSintetica())
  let { app, page } = await abrir()
  await importar(page, pdf)
  await expect.poll(() => (existsSync(dbPath()) ? contar('ocr_processamento_pendente') : 0), { timeout: 60_000 }).toBe(1)
  await app.close() // encerramento normal no meio do OCR
  ;({ app, page } = await abrir())
  try {
    await abrirPendencia(page, 'ocrInterrompido')
    await expect(page.getByTestId('ocr-interrompidos')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: 'Descartar' }).click()
    await expect(page.getByTestId('ocr-interrompidos')).toHaveCount(0)
    expect(contar('ocr_processamento_pendente')).toBe(0)
    expect(contar('documento_fisico')).toBe(0)
    expect(existsSync(path.join(tempDir, 'dados', 'ocr-pendente')) ? readdirSync(path.join(tempDir, 'dados', 'ocr-pendente')).filter((n) => n.endsWith('.enc')).length : 0).toBe(0)
  } finally { await app.close() }
})
