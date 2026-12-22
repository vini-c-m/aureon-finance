import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import officeCrypto from 'officecrypto-tool'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 *  No Electron REAL: a senha de um arquivo protegido é pedida no próprio card da importação. Perfil, banco, APPDATA e LOCALAPPDATA DESCARTÁVEIS; fatura C6 100%
 * SINTÉTICA cifrada com senhas só deste teste. Prova: (1) a recusa mostra o campo; (2) senha incorreta é tratada e NADA é guardado; (3) senha correta SEM "Lembrar" importa e
 * não guarda; (4) senha correta COM "Lembrar" importa, guarda no cofre (Configurações passa a "Cadastrada") e o card diz isso; (5) a senha nunca aparece na tela nem nos logs do
 * processo; (6) o mesmo arquivo reenviado não duplica (idempotência).
 */
const CERTA = 'senha-sintetica-e2e-card-certa-001'
const ERRADA = 'senha-sintetica-e2e-card-errada-002'
const DE_OUTRA_PESSOA = 'senha-sintetica-e2e-card-outra-003'
let base: string
test.beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-senha-card-'))
})
test.afterEach(() => {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  } catch {
    /* temporário */
  }
})

const dbPath = () => path.join(base, 'aureon.db')
const arquivoCredencial = () => path.join(base, 'local', 'AureonFinancePortfolioDev', 'secrets', 'c6-fatura-master.dpapi')
const saida: string[] = []
function abrir(): Promise<ElectronApplication> {
  return electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: {
      ...(process.env as Record<string, string>),
      AUREON_TEST_MODE: 'true',
      AUREON_DISPOSABLE_DB_PATH: dbPath(),
      APPDATA: path.join(base, 'roaming'),
      LOCALAPPDATA: path.join(base, 'local'),
      AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json')
    }
  })
}
async function janela(app: ElectronApplication): Promise<Page> {
  app.process().stdout?.on('data', (d: Buffer) => saida.push(d.toString()))
  app.process().stderr?.on('data', (d: Buffer) => saida.push(d.toString()))
  const page = await app.firstWindow()
  page.on('console', (m) => saida.push(m.text()))
  await page.waitForLoadState('domcontentloaded')
  await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
  return page
}
const contar = (sql: string) => {
  const d = new Database(dbPath(), { readonly: true })
  try {
    return Number((d.prepare(sql).pluck().get() as number) ?? 0)
  } finally {
    d.close()
  }
}
/** O lote terminou com recusa por senha, então o aviso central aparece e bloqueia a tela; a pessoa escolhe "Cadastrar depois" e segue pelo card. */
async function adiarAviso(page: Page) {
  await page.getByTestId('aviso-protegidos-depois').click({ timeout: 30_000 })
  await expect(page.getByTestId('aviso-protegidos')).toHaveCount(0)
}
async function enviar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
}

test('senha no card: recusa pede a senha, errada é tratada sem guardar, certa importa; "Lembrar" só guarda com consentimento; sem duplicar e sem vazar', async () => {
  test.setTimeout(240_000)
  const fatura = path.join(base, 'fatura-c6-sintetica.xlsx')
  writeFileSync(fatura, officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })), { password: CERTA }))

  const app = await abrir()
  try {
    const page = await janela(app)
    await enviar(page, fatura)
    await expect(page.getByTestId('progresso-importacao')).toContainText('Importação concluída', { timeout: 30_000 })
    await adiarAviso(page)

    // 1) recusada por falta de senha: o campo aparece no próprio card
    // O rótulo deixou de presumir ("Senha ausente ou incorreta").
    await expect(page.getByTestId('documento-motivo-recusa')).toContainText('Arquivo protegido por senha')
    await expect(page.getByTestId('documento-pedir-senha-texto')).toContainText('protegido por senha')

    // 2) senha incorreta (com "Lembrar" marcado): avisa e não guarda nada
    await page.getByTestId('documento-senha-campo').fill(ERRADA)
    await page.getByTestId('documento-senha-lembrar').check()
    await page.getByTestId('documento-senha-enviar').click()
    await expect(page.getByTestId('documento-pedir-senha-texto')).toContainText('não abriu este arquivo', { timeout: 30_000 })
    expect(existsSync(arquivoCredencial())).toBe(false)
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(0)

    // 3) senha correta SEM lembrar: importa, não guarda
    await page.getByTestId('documento-senha-campo').fill(CERTA)
    await page.getByTestId('documento-senha-enviar').click()
    await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText('Fatura de cartão C6', { timeout: 30_000 })
    await expect(page.getByTestId('documento-pedir-senha')).toHaveCount(0)
    await expect(page.getByTestId('documento-senha-lembrada')).toHaveCount(0)
    expect(existsSync(arquivoCredencial())).toBe(false)
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(1)
    await expect(page.getByTestId('resumo-arquivos-recusados')).toContainText('0 não importados')

    // a senha nunca aparece na tela
    expect(await page.locator('body').innerText()).not.toContain(CERTA)
    expect(await page.locator('body').innerText()).not.toContain(ERRADA)
  } finally {
    await app.close()
  }

  // 4) perfil limpo: senha correta COM "Lembrar" guarda no cofre, e o card diz isso
  rmSync(dbPath(), { force: true })
  rmSync(path.join(base, 'perfil'), { recursive: true, force: true })
  const app2 = await abrir()
  try {
    const page = await janela(app2)
    await enviar(page, fatura)
    await expect(page.getByTestId('documento-pedir-senha')).toBeVisible({ timeout: 30_000 })
    await adiarAviso(page)
    await page.getByTestId('documento-senha-campo').fill(CERTA)
    await page.getByTestId('documento-senha-lembrar').check()
    await page.getByTestId('documento-senha-enviar').click()
    await expect(page.getByTestId('documento-senha-lembrada')).toBeVisible({ timeout: 30_000 })
    expect(existsSync(arquivoCredencial())).toBe(true)
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-senhas').click() // Seções em abas
    await expect(page.getByTestId('credencial-c6Fatura-estado')).toHaveText('Cadastrada', { timeout: 10_000 })

    // 6) reenviar o MESMO arquivo: já na base, nada duplicado
    await enviar(page, fatura)
    await expect(page.getByTestId('documento-item').nth(1).getByTestId('documento-estado')).toContainText('Fatura de cartão C6', { timeout: 30_000 })
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(1)
    expect(await page.locator('body').innerText()).not.toContain(CERTA)

    // 7) outra pessoa, outra senha, mesmo tipo: "Cancelar" não importa nem altera; com "Lembrar", importa e a senha já guardada é MANTIDA, byte a byte, com aviso
    const guardada = readFileSync(arquivoCredencial())
    const outra = path.join(base, 'fatura-c6-outra-pessoa.xlsx')
    writeFileSync(outra, officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [{ ...LINHA_UNICA, descricao: 'LOJA SINTETICA DA OUTRA PESSOA' }] })), { password: DE_OUTRA_PESSOA }))
    await enviar(page, outra)
    await expect(page.getByTestId('documento-pedir-senha')).toBeVisible({ timeout: 30_000 })
    await adiarAviso(page)
    await page.getByTestId('documento-senha-campo').fill(DE_OUTRA_PESSOA)
    await page.getByTestId('documento-senha-cancelar').click()
    await expect(page.getByTestId('documento-pedir-senha')).toHaveCount(0)
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(1)
    await enviar(page, outra)
    await expect(page.getByTestId('documento-pedir-senha')).toBeVisible({ timeout: 30_000 })
    await adiarAviso(page)
    await page.getByTestId('documento-senha-campo').fill(DE_OUTRA_PESSOA)
    await page.getByTestId('documento-senha-lembrar').check()
    await page.getByTestId('documento-senha-enviar').click()
    await expect(page.getByTestId('documento-senha-nao-guardada')).toContainText('Ela foi mantida', { timeout: 30_000 })
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(2)
    expect(readFileSync(arquivoCredencial()).equals(guardada)).toBe(true)
    expect(await page.locator('body').innerText()).not.toContain(DE_OUTRA_PESSOA)
  } finally {
    await app2.close()
  }

  // 5) nada do processo (stdout/stderr/console) carrega as senhas
  const tudo = saida.join('\n')
  expect(tudo).not.toContain(CERTA)
  expect(tudo).not.toContain(ERRADA)
  expect(tudo).not.toContain(DE_OUTRA_PESSOA)
})

test('Cancelar permite tentar de novo; salvar a senha em Configurações importa sozinho, uma única vez', async () => {
  test.setTimeout(240_000)
  const fatura = path.join(base, 'fatura-c6-n14.xlsx')
  writeFileSync(fatura, officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })), { password: CERTA }))
  const app = await abrir()
  try {
    const page = await janela(app)
    await enviar(page, fatura)
    const card = page.getByTestId('documento-item').first()
    await expect(card.getByTestId('documento-pedir-senha')).toBeVisible({ timeout: 30_000 })
    await adiarAviso(page)
    // uma orientação só, sem falar em senha cadastrada que não existe, e um único atalho
    await expect(card.getByTestId('documento-orientacao')).toHaveCount(0)
    await expect(card.getByTestId('documento-cadastrar-senha')).toHaveCount(1)
    expect(await card.getByTestId('documento-pedir-senha').innerText()).not.toMatch(/senha cadastrada|já guardada/i)

    // Cancelar → o mesmo card permite informar de novo
    await card.getByTestId('documento-senha-cancelar').click()
    await expect(card.getByTestId('documento-pedir-senha')).toHaveCount(0)
    await card.getByTestId('documento-senha-informar').click()
    await expect(card.getByTestId('documento-pedir-senha')).toBeVisible()
    await card.getByTestId('documento-senha-cancelar').click()

    // cadastra a senha em Configurações pelo atalho do card
    await card.getByTestId('documento-cadastrar-senha').click()
    await page.getByTestId('credencial-c6Fatura-input').fill(CERTA)
    await page.getByTestId('credencial-c6Fatura-salvar').click()
    await expect(page.getByTestId('credencial-c6Fatura-estado')).toHaveText('Cadastrada', { timeout: 10_000 })
    await page.getByTestId('nav-adicionar-documentos').click()

    // Salvar já tentou sozinho; nenhum clique no card
    await expect(page.getByTestId('documento-tentar-cadastrada')).toHaveCount(0)
    await expect(page.getByTestId('documento-pedir-senha')).toHaveCount(0)
    await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText('Fatura de cartão C6', { timeout: 30_000 })
    await expect(page.getByTestId('documento-item')).toHaveCount(1)
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(1)
    expect(contar('SELECT COUNT(*) FROM documento_recusado WHERE resolvido_em IS NULL')).toBe(0)
    expect(await page.locator('body').innerText()).not.toContain(CERTA)
  } finally {
    await app.close()
  }
  expect(saida.join('\n')).not.toContain(CERTA)
})
