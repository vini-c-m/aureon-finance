import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import officeCrypto from 'officecrypto-tool'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 *  No Electron REAL: perfil, banco, APPDATA e LOCALAPPDATA descartáveis; faturas C6 100% sintéticas; senhas só deste teste; sem OCR. Capturas só com os campos
 * de senha vazios. Prova: recusa → senha errada → aviso de senha incorreta → senha certa → tudo importado sozinho, sem duplicar; reabrir; sem arquivo na sessão → reenvio.
 */
const CERTA = 'senha-sintetica-e2e-reprocesso-certa-001'
const ERRADA = 'senha-sintetica-e2e-reprocesso-errada-002'
let base: string
const saida: string[] = []
test.beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-reprocesso-'))
  mkdirSync(path.join(base, 'dados'))
})
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }) } catch { /* temporário */ } })

const dbPath = () => path.join(base, 'dados', 'teste.db')
const um = (sql: string) => { const d = new Database(dbPath(), { readonly: true }); try { return Number(d.prepare(sql).pluck().get()) } finally { d.close() } }
const importados = () => um("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")
const abertos = () => um('SELECT COUNT(*) FROM documento_recusado WHERE resolvido_em IS NULL')
const entidades = () => um('SELECT COUNT(*) FROM entidade_definitiva')

const EXE = process.env['AUREON_PACKAGED_EXE']
async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...(process.env as Record<string, string>), AUREON_TEST_MODE: 'true', AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_BOAS_VINDAS: 'nao', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ausente.json'), ELECTRON_RENDERER_URL: '' }
  delete (env as Record<string, string | undefined>)['ELECTRON_RUN_AS_NODE']
  const perfil = `--user-data-dir=${path.join(base, 'perfil')}`
  const app = await electron.launch(EXE ? { executablePath: EXE, args: [perfil], env } : { args: [path.resolve('dist-electron/main/index.js'), perfil], env })
  app.process().stdout?.on('data', (d: Buffer) => saida.push(d.toString()))
  app.process().stderr?.on('data', (d: Buffer) => saida.push(d.toString()))
  const page = await app.firstWindow()
  page.on('console', (m) => saida.push(m.text()))
  page.on('pageerror', (e) => saida.push(`pageerror ${e.message}`))
  await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
  return { app, page }
}
async function importar(page: Page, arquivos: string[]) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivos)
}
async function protegido(nome: string): Promise<string> {
  const arquivo = path.join(base, nome)
  const aberto = await construirFaturaC6Sintetica({ linhas: [{ ...LINHA_UNICA, descricao: `LOJA SINTETICA ${nome}` }] })
  writeFileSync(arquivo, officeCrypto.encrypt(Buffer.from(aberto), { password: CERTA }))
  return arquivo
}
async function salvar(page: Page, senha: string) {
  await page.getByTestId('credencial-c6Fatura-input').fill(senha)
  await page.getByTestId('credencial-c6Fatura-salvar').click()
}
const tamanho = async (app: ElectronApplication, page: Page, w: number, h: number) => {
  await app.evaluate(({ BrowserWindow }, [l, a]) => BrowserWindow.getAllWindows()[0]!.setContentSize(l, a), [w, h] as const)
  await page.waitForTimeout(500)
}
/** O card está parado, dentro da janela, com botões e X visíveis e sem corte horizontal; capturas nas duas resoluções pedidas. */
async function conferirCard(app: ElectronApplication, page: Page, nome: string) {
  for (const [w, h] of [[1366, 768], [1920, 1080], [1536, 1024]] as const) {
    await tamanho(app, page, w, h)
    const g = await page.evaluate(() => {
      const card = document.querySelector('.imersivo__card') as HTMLElement
      const c = card.getBoundingClientRect(), m = document.querySelector('.imersivo__miolo') as HTMLElement
      const dentro = [...card.querySelectorAll('button')].every((b) => { const x = b.getBoundingClientRect(); return x.bottom <= c.bottom + 0.5 && x.right <= c.right + 0.5 && x.top >= c.top && x.height >= 44 })
      return {
        centro: Math.abs((c.left + c.right) / 2 - innerWidth / 2), cabe: c.top >= 0 && c.bottom <= innerHeight && c.left >= 0 && c.right <= innerWidth, dentro,
        rolagemH: document.documentElement.scrollWidth - innerWidth, cortadoH: m.scrollWidth - m.clientWidth, cortadoV: m.scrollHeight - m.clientHeight,
        animando: document.getAnimations().filter((a) => a.playState === 'running' && (a.effect as KeyframeEffect | null)?.target?.closest('.imersivo')).length,
        desfoque: [...document.querySelectorAll('.imersivo, .imersivo *')].filter((e) => getComputedStyle(e).backdropFilter !== 'none').length
      }
    })
    console.log('geometria', nome, w, h, JSON.stringify(g))
    expect(g.centro).toBeLessThan(2)
    expect(g.cabe).toBe(true)
    expect(g.dentro).toBe(true)
    expect(g.rolagemH).toBeLessThanOrEqual(0)
    expect(g.cortadoH).toBe(0)
    expect(g.animando).toBe(0)
    expect(g.desfoque).toBe(0)
    await page.screenshot({ path: test.info().outputPath(`${nome}-${w}.png`) })
  }
  await tamanho(app, page, 1366, 768)
}

test('Senha errada avisa uma vez; a certa importa tudo sozinha, sem duplicar; sem arquivo na sessão, pede reenvio; nenhuma senha vaza', async () => {
  test.setTimeout(240_000)
  const arquivos = [await protegido('janeiro.xlsx'), await protegido('fevereiro.xlsx'), await protegido('marco.xlsx')]
  const copia = path.join(base, 'janeiro-copia.xlsx')
  writeFileSync(copia, readFileSync(arquivos[0]!))

  let { app, page } = await abrir()
  try {
    await importar(page, [...arquivos, copia])
    const protegidos = page.getByTestId('aviso-protegidos')
    await expect(protegidos).toContainText('3 documentosprecisam de senha', { timeout: 60_000 })
    await page.waitForTimeout(900)
    await conferirCard(app, page, 'protegidos')
    await page.getByTestId('aviso-protegidos-agora').click()
    await expect(page.getByTestId('config-grupo-senhas')).toBeVisible()
    await expect(page.locator('.imersivo')).toHaveCount(0)
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('3')

    await salvar(page, ERRADA)
    const incorreta = page.getByTestId('aviso-senha-incorreta')
    await expect(incorreta).toContainText('Não foi possível abrir3 documentoscom a senha cadastrada.', { timeout: 60_000 })
    await expect(page.getByTestId('aviso-senha-incorreta-lista').locator('li')).toHaveText(['janeiro.xlsx', 'fevereiro.xlsx', 'marco.xlsx'])
    await expect(page.getByTestId('aviso-senha-incorreta-c6')).toBeVisible()
    await expect(page.locator('.imersivo')).toHaveCount(1)
    expect(importados()).toBe(0)
    expect(abertos()).toBe(3)
    const tentativas = () => um('SELECT SUM(tentativas) FROM documento_recusado')
    const depois = tentativas()
    await page.waitForTimeout(2_000)
    expect(tentativas()).toBe(depois) // nenhuma repetição sozinha
    await page.waitForTimeout(100)
    await conferirCard(app, page, 'senha-incorreta')
    await page.getByTestId('aviso-senha-incorreta-agora').click()
    await expect(page.getByTestId('config-grupo-senhas')).toBeVisible()
    await expect(page.locator('.imersivo')).toHaveCount(0)

    await salvar(page, CERTA)
    await expect(page.getByTestId('reprocessamento-importados')).toContainText('3 documentos foram importados e saíram das pendências.', { timeout: 60_000 })
    expect(importados()).toBe(3)
    expect(abertos()).toBe(0)
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('3') // já são as decisões criadas pela importação (mês das 3 faturas sintéticas), não as recusas
    await expect(page.locator('.imersivo')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('configuracoes-depois.png') })

    await page.getByTestId('nav-adicionar-documentos').click()
    await expect(page.getByTestId('documento-item')).toHaveCount(4)
    await expect(page.getByTestId('documento-pedir-senha')).toHaveCount(0)
    await expect(page.getByTestId('documento-motivo-recusa')).toHaveCount(0)
    await expect(page.getByTestId('documento-tentar-cadastrada')).toHaveCount(0)
    await expect(page.getByTestId('documentos-recusados-em-documentos')).toHaveCount(0)
    await expect(page.getByTestId('documentos-organizados')).toContainText('3')
    await expect(page.getByTestId('resumo-arquivos-recusados')).toContainText('0 não importados')
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pc-abrir-documentosRecusados')).toHaveCount(0)
    expect(await page.locator('body').innerText()).not.toMatch(/senha-sintetica/)
  } finally { await app.close() }

  const antes = entidades()
  ;({ app, page } = await abrir())
  try {
    await page.waitForTimeout(1_500)
    await expect(page.locator('.imersivo')).toHaveCount(0)
    expect(importados()).toBe(3)
    expect(entidades()).toBe(antes)
    await importar(page, [arquivos[0]!]) // reenviar depois de reabrir não duplica
    await expect(page.getByTestId('progresso-importacao')).toContainText('Importação concluída', { timeout: 30_000 })
    expect(importados()).toBe(3)
    expect(entidades()).toBe(antes)

    // documento recusado e aplicativo reaberto: o arquivo não está mais disponível
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-senhas').click()
    await page.getByTestId('credencial-c6Fatura-remover').click()
    await expect(page.getByTestId('credencial-c6Fatura-estado')).toHaveText('Nenhuma senha cadastrada', { timeout: 10_000 })
    await importar(page, [await protegido('abril.xlsx')])
    await page.getByTestId('aviso-protegidos-fechar').click({ timeout: 30_000 })
  } finally { await app.close() }

  ;({ app, page } = await abrir())
  try {
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-senhas').click()
    await salvar(page, CERTA)
    const nota = page.getByTestId('reprocessamento-sem-arquivo')
    await expect(nota).toContainText('Há 1 documento recusado por senha cujo arquivo não está mais disponível', { timeout: 30_000 })
    await expect(nota).toContainText('Envie esse arquivo de novo em Documentos')
    expect(importados()).toBe(3)
    expect(abertos()).toBe(1)
    await expect(page.locator('.imersivo')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('sem-arquivo.png') })
  } finally { await app.close() }

  const tudo = saida.join('\n')
  const banco = readFileSync(dbPath()).toString('latin1')
  for (const segredo of [CERTA, ERRADA]) {
    expect(tudo).not.toContain(segredo)
    expect(banco).not.toContain(segredo)
  }
  expect(tudo).not.toContain('pageerror')
})

test('Sem sair de Configurações, o selo de Pendências zera assim que a senha salva resolve o único documento', async () => {
  test.setTimeout(150_000)
  const { app, page } = await abrir()
  try {
    await importar(page, [await protegido('unica.xlsx')])
    await page.getByTestId('aviso-protegidos-agora').click({ timeout: 60_000 })
    await expect(page.locator('.imersivo')).toHaveCount(0)
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1')
    await salvar(page, CERTA)
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0, { timeout: 30_000 })
    await expect(page.getByTestId('config-grupo-senhas')).toBeVisible()
    expect(importados()).toBe(1)
    expect(abertos()).toBe(0)
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pc-abrir-documentosRecusados')).toHaveCount(0)
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0)
  } finally { await app.close() }
})
