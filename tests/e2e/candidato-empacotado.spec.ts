import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirPdfA4Sintetico, pdfA4Textual, pdfA4TextoSobreImagem } from '../unit/ingestion/itau-ocr/fixtures.js'

/**
 * Candidato — o MESMO conteúdo do instalador (`win-unpacked`, `AUREON_PACKAGED_EXE`), em perfil, banco, APPDATA e LOCALAPPDATA DESCARTÁVEIS. O instalador
 * NSIS não é executado aqui (instalaria sobre esta conta); o `win-unpacked` é o conteúdo que ele instala (a integridade do NSIS é provada por extração).
 * O pacote v9, as chaves públicas e a chave de conteúdo REAIS embutidos instalam a base SOZINHOS, sem senha, código ou envelope; o
 * PIN é independente. Nenhum documento real, nenhum OCR; nada da base é impresso (só a versão ativa). Em modo de teste o empacotado usa a pasta de segredos
 * `AureonFinancePortfolioDev`; o modo PRODUÇÃO usa o perfil real do Windows e por isso NÃO é executado aqui.
 */
const EXE = process.env['AUREON_PACKAGED_EXE'] ?? ''
test.skip(!EXE || !existsSync(EXE), 'defina AUREON_PACKAGED_EXE com o win-unpacked do candidato (skip explícito)')

const PIN = '482915'
const homeVisivel = (p: Page) => p.locator('.app-content__corpo[data-tela="home"]')
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-candidato-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const dbPath = () => path.join(base, 'dados', 'aureon.db')
const segredos = (pasta: 'AureonFinancePortfolio' | 'AureonFinancePortfolioDev') => path.join(base, 'local', pasta, 'secrets')
const consultar = <T>(sql: string): T[] => { const d = new Database(dbPath(), { readonly: true }); try { return d.prepare(sql).all() as T[] } finally { d.close() } }
const versaoAtiva = () => consultar<{ versao: number | null }>('SELECT versao FROM base_conhecimento_ativa WHERE id = 1')[0]?.versao ?? null

function ambiente(extra: Record<string, string> = {}): Record<string, string> {
  return { ...(process.env as Record<string, string>), AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json'), AUREON_TEST_RECURSOS_BASE: '', ...extra }
}
/** O candidato empacotado (produção). */
const abrirCandidato = (extra: Record<string, string> = {}): Promise<ElectronApplication> => electron.launch({ executablePath: EXE, args: [`--user-data-dir=${path.join(base, 'perfil')}`], env: ambiente(extra) })

/** Só requisições de rede reais contam (o app carrega de file://). */
function vigiarRede(page: Page): string[] {
  const externas: string[] = []
  page.on('request', (r) => { const u = r.url(); if (/^https?:\/\//i.test(u) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(u)) externas.push(new URL(u).host) })
  return externas
}

async function criarPinPeloApp(abrir: () => Promise<ElectronApplication>): Promise<void> {
  const app = await abrir()
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.getByTestId('abertura-entrar')).toBeEnabled({ timeout: 30_000 })
    await page.getByTestId('abertura-entrar').click()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 30_000 })
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    await page.getByTestId('pin-ativar').click()
    await page.getByTestId('pin-novo').fill(PIN)
    await page.getByTestId('pin-confirmar').fill(PIN)
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-codigo')).toBeVisible()
    await page.getByTestId('pin-codigo-guardei').check()
    await page.getByTestId('pin-codigo-concluir').click()
    await expect(page.getByTestId('pin-estado')).toHaveText('PIN ativo')
  } finally { await app.close() }
}

async function digitarPin(page: Page, pin: string) {
  await page.getByTestId('abertura-pin-campo').fill(pin)
  await page.getByTestId('abertura-pin-entrar').click()
}
const recusaDeIpc = (page: Page) => page.evaluate(async () => { try { await (window as unknown as { aureon: { db: { health: () => Promise<unknown> } } }).aureon.db.health(); return 'executou' } catch (e) { return (e as Error).message } })

test('candidato + pacote v9 e chave de conteúdo REAIS embutidos: a base fica ativa SOZINHA na primeira abertura — sem senha, código ou envelope; reabre ativa; nenhuma rede', async () => {
  test.setTimeout(180_000)
  const recursos = path.join(path.dirname(EXE), 'resources', 'base-conhecimento')
  const nomes = readdirSync(recursos).sort()
  expect(nomes.some((n) => n.endsWith('.aureonpack'))).toBe(true)
  expect(nomes).toContain('chaves-publicas.json')
  expect(nomes).toContain('chave-conteudo.aureonchave')
  expect(nomes.filter((n) => /aureonsenha|dpapi|privad/i.test(n))).toEqual([]) // nenhum envelope de senha e nenhuma chave privada no instalador
  let app = await abrirCandidato({ AUREON_BOAS_VINDAS: 'sim' })
  try {
    const page = await app.firstWindow()
    const rede = vigiarRede(page)
    await expect(page.getByTestId('abertura-entrar')).toBeVisible({ timeout: 30_000 })
    for (const id of ['abertura-ativar', 'abertura-ativacao-campo', 'aviso-motor-inativo']) await expect(page.getByTestId(id)).toHaveCount(0)
    await page.getByTestId('abertura-entrar').click()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 30_000 })
    await expect(page.getByTestId('aviso-motor-inativo')).toHaveCount(0)
    expect(await page.locator('body').innerText()).not.toMatch(/senha de ativa|c[óo]digo de ativa|Ative seu Aureon/i)
    expect(rede).toEqual([])
  } finally { await app.close() }
  expect(versaoAtiva()).toBe(9)
  for (const p of ['AureonFinancePortfolio', 'AureonFinancePortfolioDev'] as const) expect(existsSync(path.join(segredos(p), 'base-conhecimento-chave.dpapi'))).toBe(false)
  app = await abrirCandidato()
  try {
    await expect(homeVisivel(await app.firstWindow())).toHaveCount(1, { timeout: 30_000 })
  } finally { await app.close() }
  expect(versaoAtiva()).toBe(9)
})

test('candidato: o PIN é independente da base — criar PIN; reabrir pede só o PIN; errado não abre e bloqueia com espera; o certo abre; a base continua ativa', async () => {
  test.setTimeout(300_000)
  const comCartao = { AUREON_BOAS_VINDAS: 'sim' }
  await criarPinPeloApp(() => abrirCandidato(comCartao))
  expect(versaoAtiva()).toBe(9) // instalada sozinha antes de qualquer PIN
  let app = await abrirCandidato(comCartao)
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.getByTestId('abertura-ativar')).toHaveCount(0)
    expect(await recusaDeIpc(page)).toContain('app-bloqueado')
    await page.getByTestId('abertura-entrar').click()
    await expect(page.getByTestId('abertura-pin-titulo')).toHaveText('DIGITE SEU PIN')
    for (const errado of ['111111', '111112', '111113']) { await digitarPin(page, errado) }
    await expect(page.getByTestId('abertura-pin-erro')).toContainText('Aguarde')
    await expect(homeVisivel(page)).toHaveCount(0)
    expect(await recusaDeIpc(page)).toContain('app-bloqueado')
  } finally { await app.close() }
  app = await abrirCandidato(comCartao)
  try {
    const page = await app.firstWindow()
    await page.getByTestId('abertura-entrar').click()
    await digitarPin(page, PIN)
    await expect(async () => {
      if (await homeVisivel(page).count() === 0) { await page.getByTestId('abertura-pin-campo').fill(PIN); await page.getByTestId('abertura-pin-entrar').click() }
      await expect(homeVisivel(page)).toHaveCount(1, { timeout: 1500 })
    }).toPass({ timeout: 90_000, intervals: [3000] })
  } finally { await app.close() }
  expect(versaoAtiva()).toBe(9)
})

test('candidato: PDF escaneado e HÍBRIDO mostram o aviso com as duas ações e nada é gravado; PDF digital nunca é interrompido', async () => {
  test.setTimeout(240_000)
  const escrever = (nome: string, bytes: Uint8Array) => { const f = path.join(base, nome); writeFileSync(f, bytes); return f }
  const escaneado = escrever('escaneado.pdf', construirPdfA4Sintetico())
  const hibrido = escrever('hibrido.pdf', pdfA4TextoSobreImagem())
  const digital = escrever('digital.pdf', pdfA4Textual())
  const app = await abrirCandidato({ AUREON_TEST_RECURSOS_BASE: path.join(base, 'sem-recursos') })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByTestId('nav-adicionar-documentos').click()
    const contar = () => { const d = new Database(dbPath(), { readonly: true }); try { return (d.prepare('SELECT (SELECT COUNT(*) FROM entidade_definitiva) + (SELECT COUNT(*) FROM item_proposto) AS n').get() as { n: number }).n } finally { d.close() } }
    const enviar = async (arquivo: string) => { const c = page.waitForEvent('filechooser'); await page.getByRole('button', { name: 'Selecionar documentos' }).click(); await (await c).setFiles(arquivo) }
    for (const pdf of [escaneado, hibrido]) {
      await enviar(pdf)
      await expect(page.getByTestId('aviso-ocr-antes')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('aviso-ocr-continuar')).toBeVisible()
      await expect(page.getByTestId('aviso-ocr-outro-arquivo')).toBeVisible()
      expect(contar()).toBe(0)
      const c = page.waitForEvent('filechooser')
      await page.getByTestId('aviso-ocr-outro-arquivo').click()
      await (await c).setFiles([])
      await expect(page.getByTestId('aviso-ocr-antes')).toHaveCount(0)
    }
    await enviar(digital)
    await page.waitForTimeout(1500)
    await expect(page.getByTestId('aviso-ocr-antes')).toHaveCount(0)
    expect(contar()).toBe(0)
  } finally { await app.close() }
})
