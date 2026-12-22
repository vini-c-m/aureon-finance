import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Backup e restauração no Electron REAL. Dois "computadores": cada um com perfil do Electron, banco, APPDATA e LOCALAPPDATA próprios e
 * descartáveis (inclusive o `Local State` do safeStorage, então a chave selada em A NÃO abre em B). Dado 100% sintético; nenhum
 * documento, banco ou credencial real. Em modo de teste os diálogos de arquivo são substituídos por AUREON_TEST_BACKUP_ARQUIVO.
 */
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
/** Com AUREON_E2E_EXE_EMPACOTADO apontando para dist/win-unpacked/Aureon Finance.exe, o MESMO teste roda contra o aplicativo empacotado. */
const EXE_EMPACOTADO = process.env['AUREON_E2E_EXE_EMPACOTADO']
const SENHA = 'senha-do-backup-e2e-123'
let base: string

test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-backup-')) })
test.afterEach(() => {
  try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* handle transitório do Windows */ }
})

const dadosDe = (pc: string) => path.join(base, pc)
const dbDe = (pc: string) => path.join(dadosDe(pc), 'aureon.db')

async function abrir(pc: string, arquivoBackup: string): Promise<{ app: ElectronApplication; page: Page }> {
  mkdirSync(dadosDe(pc), { recursive: true })
  const app = await electron.launch({
    ...(EXE_EMPACOTADO ? { executablePath: EXE_EMPACOTADO } : {}),
    args: [...(EXE_EMPACOTADO ? [] : [mainEntry]), `--user-data-dir=${path.join(base, `${pc}-perfil`)}`],
    env: {
      ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbDe(pc), AUREON_TEST_BACKUP_ARQUIVO: arquivoBackup,
      APPDATA: path.join(base, `${pc}-roaming`), LOCALAPPDATA: path.join(base, `${pc}-local`)
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

const consultar = <T,>(pc: string, sql: string): T[] => {
  const db = new Database(dbDe(pc), { readonly: true })
  try { return db.prepare(sql).all() as T[] } finally { db.close() }
}
const contar = (pc: string, tabela: string) => (consultar<{ c: number }>(pc, `SELECT COUNT(*) c FROM ${tabela}`)[0]!.c)
const arquivosEnc = (pc: string) => (existsSync(path.join(dadosDe(pc), 'retencao')) ? readdirSync(path.join(dadosDe(pc), 'retencao')).filter((n) => n.endsWith('.enc')) : [])
const shaEnc = (pc: string, nome: string) => createHash('sha256').update(readFileSync(path.join(dadosDe(pc), 'retencao', nome))).digest('hex')

async function importar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  await expect(page.getByTestId('documento-item').getByTestId('documento-estado')).toContainText(/organizado|já/i, { timeout: 40_000 })
}

test('Electron real: criar backup no computador A e restaurar no computador B (perfil e chave de cofre diferentes)', async () => {
  test.setTimeout(240_000)
  const arquivoBackup = path.join(base, 'Aureon-backup-e2e.aureonbak')
  const extrato = path.join(base, 'extrato.xlsx')
  writeFileSync(extrato, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))

  // --- Computador A: importa, vê o lembrete, cria o backup.
  let { app, page } = await abrir('A', arquivoBackup)
  let nomeEnc: string
  let hashEnc: string
  try {
    await importar(page, extrato)
    expect(contar('A', 'entidade_definitiva')).toBe(2)
    await expect.poll(() => arquivosEnc('A').length, { timeout: 15_000 }).toBe(1) // documento financeiro reconhecido → retido, cifrado
    nomeEnc = arquivosEnc('A')[0]!
    hashEnc = shaEnc('A', nomeEnc)

    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-backup').click() // Seções em abas
    await expect(page.getByTestId('backup-lembrete')).toContainText('ainda não fez nenhum backup')
    await expect(page.getByTestId('backup-criar')).toBeDisabled()
    await page.getByTestId('backup-senha').fill('curta')
    await expect(page.getByTestId('backup-senha-curta')).toBeVisible()
    await page.getByTestId('backup-senha').fill(SENHA)
    await page.getByTestId('backup-confirmacao').fill(SENHA)
    await page.getByTestId('backup-criar').click()
    await expect(page.getByTestId('backup-sucesso')).toContainText('Backup criado e verificado', { timeout: 60_000 })
    await expect(page.getByTestId('backup-lembrete')).toHaveCount(0)
    await expect(page.getByTestId('backup-ultimo')).toBeVisible()
    await expect(page.getByTestId('backup-senha')).toHaveValue('')
    expect(statSync(arquivoBackup).size).toBeGreaterThan(1000)
    // o arquivo não expõe nada em claro
    const bytes = readFileSync(arquivoBackup)
    for (const proibido of ['SQLite format 3', SENHA, 'PK\u0003\u0004']) expect(bytes.includes(Buffer.from(proibido))).toBe(false)
    expect(readdirSync(dadosDe('A')).filter((n) => n.startsWith('.backup-tmp-'))).toEqual([])
  } finally {
    await app.close()
  }

  // --- Computador B: instalação nova e independente. Restaura com senha errada (recusa) e depois com a certa (confirmação explícita).
  ;({ app, page } = await abrir('B', arquivoBackup))
  try {
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-backup').click() // Seções em abas
    await page.getByTestId('backup-restaurar-senha').fill('senha-errada-123456')
    await page.getByTestId('backup-restaurar-escolher').click()
    await expect(page.getByTestId('backup-erro-restaurar')).toContainText('Senha incorreta.', { timeout: 60_000 })
    await expect(page.getByTestId('backup-confirmar')).toHaveCount(0)
    expect(contar('B', 'entidade_definitiva')).toBe(0) // nada mudou

    await page.getByTestId('backup-restaurar-senha').fill(SENHA)
    await page.getByTestId('backup-restaurar-escolher').click()
    await expect(page.getByTestId('backup-aviso-substituicao')).toContainText('substitui TODOS os dados', { timeout: 60_000 })
    await expect(page.getByTestId('backup-resumo-backup')).toContainText('1 documentos')
    await expect(page.getByTestId('backup-resumo-atual')).toContainText('0 documentos')
    expect(contar('B', 'entidade_definitiva')).toBe(0) // verificar não altera nada

    const saiu = new Promise<void>((resolve) => app.process().once('exit', () => resolve()))
    await page.getByTestId('backup-confirmar-restauracao').click()
    await expect(page.getByTestId('backup-reiniciando')).toBeVisible({ timeout: 90_000 })
    await saiu // o app reinicia sozinho em produção; em modo de teste apenas encerra
  } catch (e) {
    await app.close().catch(() => undefined)
    throw e
  }

  // --- B reaberto: dados e documento retido restaurados; a chave foi reselada com o cofre de B.
  ;({ app, page } = await abrir('B', arquivoBackup))
  try {
    expect(contar('B', 'entidade_definitiva')).toBe(2)
    expect(contar('B', 'documento_retido')).toBe(1)
    expect(arquivosEnc('B')).toEqual([nomeEnc])
    expect(shaEnc('B', nomeEnc)).toBe(hashEnc)
    expect(readdirSync(dadosDe('B')).filter((n) => n.startsWith('anterior-'))).toHaveLength(1) // estado anterior preservado
    expect(readdirSync(dadosDe('B')).filter((n) => n.startsWith('.restauracao-') || n === 'restauracao.diario.json')).toEqual([])
    await expect(page.getByTestId('nav-home')).toBeVisible()

    // Reapresenta o MESMO documento em B: a retenção precisa decifrar o arquivo restaurado com a chave reselada (sem reparar nem duplicar)
    // e nenhum fato financeiro novo pode surgir.
    await importar(page, extrato)
    expect(contar('B', 'entidade_definitiva')).toBe(2)
    expect(contar('B', 'documento_retido')).toBe(1)
    expect(shaEnc('B', nomeEnc)).toBe(hashEnc) // 'ja-retido': o arquivo cifrado não foi regravado
  } finally {
    await app.close()
  }
})
