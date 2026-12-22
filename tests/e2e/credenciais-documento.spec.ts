import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import officeCrypto from 'officecrypto-tool'
import { construirFaturaC6Sintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { lerCredencialDpapi } from '../../app/secrets/credencial-dpapi-dev.js'

/**
 * E2E Electron real — cadastro/troca/remoção de credenciais de documentos protegidos pela UI de
 * Configurações (correção "senha não pode depender de script/terminal"). ISOLAMENTO TOTAL da credencial
 * real do desenvolvedor: `LOCALAPPDATA` é sobrescrito para um diretório descartável próprio deste teste
 * (mesmo padrão de `tests/integration/helpers-escopo-fatura.ts`), nunca `AUREON_DISPOSABLE_DB_PATH`
 * sozinho. Documento usado para provar reuso é 100% sintético, cifrado com uma senha conhecida só deste
 * teste — nunca um documento real.
 *
 * PROVA ATIVA (não só isolamento por desenho): cada teste compara hash SHA-256 + mtime dos TRÊS arquivos
 * de credencial REAIS (`%LOCALAPPDATA%\AureonFinancePortfolioDev\secrets\*.dpapi`, se existirem nesta máquina)
 * antes e depois — só leitura, nunca move/sobrescreve o original. `process.env['LOCALAPPDATA']` aqui é o
 * do processo de TESTE (Node/Playwright), nunca afetado pelo override passado só ao processo filho
 * (Electron) via `env` de `electron.launch` — por isso resolve sempre o caminho REAL, mesmo durante o teste.
 */
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const NOMES_CREDENCIAL_REAL = ['c6-extrato-conta.dpapi', 'c6-fatura-master.dpapi', 'itau-fatura.dpapi']

function snapshotCredenciaisReais(): Map<string, { hash: string; mtimeMs: number } | null> {
  const base = process.env['LOCALAPPDATA']
  const mapa = new Map<string, { hash: string; mtimeMs: number } | null>()
  for (const nome of NOMES_CREDENCIAL_REAL) {
    const caminho = base ? path.join(base, 'AureonFinancePortfolioDev', 'secrets', nome) : null
    if (!caminho || !existsSync(caminho)) {
      mapa.set(nome, null)
      continue
    }
    mapa.set(nome, { hash: createHash('sha256').update(readFileSync(caminho)).digest('hex'), mtimeMs: statSync(caminho).mtimeMs })
  }
  return mapa
}

let tempDir: string
let localAppData: string
let snapshotAntes: Map<string, { hash: string; mtimeMs: number } | null>
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-credenciais-'))
  localAppData = path.join(tempDir, 'AppData')
  snapshotAntes = snapshotCredenciaisReais()
})
test.afterEach(() => {
  // Prova ativa: as credenciais REAIS desta máquina (se existirem) permanecem byte-a-byte e mtime-a-mtime
  // idênticas — nunca tocadas por este teste, mesmo indiretamente. Falha aqui pararia o teste, nunca
  // silenciosamente restauraria/sobrescreveria o arquivo.
  const snapshotDepois = snapshotCredenciaisReais()
  for (const nome of NOMES_CREDENCIAL_REAL) {
    expect(snapshotDepois.get(nome), `credencial real "${nome}" foi alterada por este teste`).toEqual(snapshotAntes.get(nome))
  }
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
  }
})

async function abrir(dbPath: string): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({
    args: [mainEntry],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, LOCALAPPDATA: localAppData }
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function abrirConfiguracoes(window: Page) {
  await window.getByTestId('nav-configuracoes').click()
  await window.getByTestId('config-aba-senhas').click() // Seções em abas
  await expect(window.getByTestId('configuracoes-credenciais-documento')).toBeVisible({ timeout: 15_000 })
}

test('Electron real: as três credenciais aparecem "ausente" quando nenhuma foi cadastrada (LOCALAPPDATA isolado, nunca a credencial real)', async () => {
  test.setTimeout(60_000)
  const dbPath = path.join(tempDir, 'e2e-cred-ausente.db')
  const { app, window } = await abrir(dbPath)
  try {
    await abrirConfiguracoes(window)
    await expect(window.getByTestId('credencial-c6Extrato-estado')).toHaveText('Nenhuma senha cadastrada')
    await expect(window.getByTestId('credencial-c6Fatura-estado')).toHaveText('Nenhuma senha cadastrada')
    await expect(window.getByTestId('credencial-itauFatura-estado')).toHaveText('Nenhuma senha cadastrada')
    // Sem credencial cadastrada, nenhum botão de remoção aparece (nada a remover).
    await expect(window.getByTestId('credencial-c6Extrato-remover')).not.toBeVisible()
  } finally {
    await app.close()
  }
})

test('Electron real: cadastrar, trocar e remover credencial C6 Extrato pela UI — nunca ecoa a senha de volta', async () => {
  test.setTimeout(60_000)
  const dbPath = path.join(tempDir, 'e2e-cred-crud.db')
  const { app, window } = await abrir(dbPath)
  try {
    await abrirConfiguracoes(window)

    // Caminho EFETIVO onde a credencial é escrita — nunca o real da máquina, sempre o LOCALAPPDATA isolado
    // deste teste. Confirmado antes de qualquer cadastro: ainda não existe.
    const caminhoEfetivo = path.join(localAppData, 'AureonFinancePortfolioDev', 'secrets', 'c6-extrato-conta.dpapi')
    expect(existsSync(caminhoEfetivo)).toBe(false)

    // Cadastro.
    await window.getByTestId('credencial-c6Extrato-input').fill('senha-teste-um')
    await window.getByTestId('credencial-c6Extrato-salvar').click()
    await expect(window.getByTestId('credenciais-documento-sucesso')).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('credencial-c6Extrato-estado')).toHaveText('Cadastrada', { timeout: 10_000 })
    // Campo nunca retém a senha digitada depois de salvar (write-only no CAMPO — não é garantia sobre
    // memória do processo; ver nota no relatório desta auditoria).
    await expect(window.getByTestId('credencial-c6Extrato-input')).toHaveValue('')

    const textoTela = await window.locator('body').innerText()
    expect(textoTela).not.toContain('senha-teste-um')

    // Prova de local efetivo + conteúdo real: o arquivo existe exatamente no caminho isolado esperado, e
    // decifra (via o MESMO `lerCredencialDpapi` que o pipeline usa) para a senha realmente digitada.
    expect(existsSync(caminhoEfetivo)).toBe(true)
    const lido1 = lerCredencialDpapi(caminhoEfetivo)
    expect(lido1).toEqual({ presente: true, senha: 'senha-teste-um' })

    // Troca — botão vira "Trocar" quando já cadastrada.
    await expect(window.getByTestId('credencial-c6Extrato-salvar')).toHaveText('Trocar')
    await window.getByTestId('credencial-c6Extrato-input').fill('senha-teste-dois')
    await window.getByTestId('credencial-c6Extrato-salvar').click()
    await expect(window.getByTestId('credenciais-documento-sucesso')).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('credencial-c6Extrato-estado')).toHaveText('Cadastrada')

    // Troca realmente substituiu o conteúdo (não manteve nem acrescentou a senha antiga).
    const lido2 = lerCredencialDpapi(caminhoEfetivo)
    expect(lido2).toEqual({ presente: true, senha: 'senha-teste-dois' })

    // Remoção.
    await window.getByTestId('credencial-c6Extrato-remover').click()
    await expect(window.getByTestId('credenciais-documento-sucesso')).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('credencial-c6Extrato-estado')).toHaveText('Nenhuma senha cadastrada', { timeout: 10_000 })
    await expect(window.getByTestId('credencial-c6Extrato-remover')).not.toBeVisible()

    // Remoção apagou de fato o arquivo no caminho efetivo (nunca só "escondeu" na UI).
    expect(existsSync(caminhoEfetivo)).toBe(false)
  } finally {
    await app.close()
  }
})

test('Electron real: credencial cadastrada sobrevive ao reinício do app (mesmo LOCALAPPDATA isolado)', async () => {
  test.setTimeout(60_000)
  const dbPath = path.join(tempDir, 'e2e-cred-reinicio.db')

  const s1 = await abrir(dbPath)
  try {
    await abrirConfiguracoes(s1.window)
    await s1.window.getByTestId('credencial-itauFatura-input').fill('senha-persistente')
    await s1.window.getByTestId('credencial-itauFatura-salvar').click()
    await expect(s1.window.getByTestId('credencial-itauFatura-estado')).toHaveText('Cadastrada', { timeout: 10_000 })
  } finally {
    await s1.app.close()
  }

  const s2 = await abrir(dbPath)
  try {
    await abrirConfiguracoes(s2.window)
    await expect(s2.window.getByTestId('credencial-itauFatura-estado')).toHaveText('Cadastrada', { timeout: 10_000 })
  } finally {
    await s2.app.close()
  }
})

test('Electron real: senha cadastrada pela UI é a MESMA lida pelo pipeline de importação — documento sintético protegido é aberto de verdade', async () => {
  test.setTimeout(60_000)
  const senha = 'senha-cadastrada-pela-ui-000'
  const bytesSemCifra = await construirFaturaC6Sintetica({ linhas: [] })
  const bytesCifrados = officeCrypto.encrypt(Buffer.from(bytesSemCifra), { password: senha })
  const arquivoTemporario = path.join(tempDir, 'fatura-c6-sintetica.xlsx')
  writeFileSync(arquivoTemporario, bytesCifrados)

  const dbPath = path.join(tempDir, 'e2e-cred-reuso-pipeline.db')
  const { app, window } = await abrir(dbPath)
  try {
    await abrirConfiguracoes(window)
    await window.getByTestId('credencial-c6Fatura-input').fill(senha)
    await window.getByTestId('credencial-c6Fatura-salvar').click()
    await expect(window.getByTestId('credencial-c6Fatura-estado')).toHaveText('Cadastrada', { timeout: 10_000 })

    await window.getByTestId('nav-adicionar-documentos').click()
    const chooser = window.waitForEvent('filechooser')
    await window.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(arquivoTemporario)
    const item = window.getByTestId('documento-item').first()
    await expect(item.getByTestId('documento-estado')).toContainText('Fatura de cartão C6', { timeout: 15_000 })
  } finally {
    await app.close()
  }
})
