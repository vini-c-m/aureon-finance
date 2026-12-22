import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { irParaMovimentacoes } from './helpers-navegacao.js'
import { irParaPatrimonio } from './helpers-patrimonio.js'

/**
 *  (auditoria final) no Electron REAL: uma falha de leitura do banco nunca aparece como "Nenhuma movimentação organizada ainda".
 * Mesma injeção do ensaio da auditoria independente — os SELECTs de `entidade_definitiva` que projetam `payload_json` lançam um erro enquanto a chave
 * `__aureonFalhaLeitura` estiver ligada no processo principal; nada de SQL, tabela ou dado é modificado. Banco, perfil e LOCALAPPDATA
 * descartáveis; dados 100% sintéticos.
 */
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-qa001-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

function principalComInjecao(): string {
  const helper = path.join(base, 'principal-com-injecao.cjs')
  writeFileSync(helper, [
    `const DB = require(${JSON.stringify(path.resolve('node_modules/better-sqlite3'))})`,
    'const original = DB.prototype.prepare',
    'DB.prototype.prepare = function (sql, ...args) {',
    "  if (globalThis.__aureonFalhaLeitura && /^\\s*select/i.test(sql) && /entidade_definitiva/.test(sql) && /payload_json/.test(sql)) throw new Error('qa-read-fault')",
    '  return original.call(this, sql, ...args)',
    '}',
    `require(${JSON.stringify(path.resolve('dist-electron/main/index.js'))})`
  ].join('\n'))
  return helper
}

const dbPath = (sub: string) => path.join(base, 'dados', `${sub}.db`)
const lancar = (sub: string, extra: Record<string, string> = {}) => {
  const env: Record<string, string | undefined> = { ...process.env, ...extra, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(sub), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'referencias-inexistentes.json') }
  delete env['ELECTRON_RUN_AS_NODE']
  return electron.launch({ args: [principalComInjecao(), `--user-data-dir=${path.join(base, 'perfil-' + sub)}`], env })
}
const falha = (app: ElectronApplication, ligada: boolean) => app.evaluate((_e, v) => { (globalThis as { __aureonFalhaLeitura?: boolean }).__aureonFalhaLeitura = v }, ligada)

async function importar(page: Page) {
  const conta = path.join(base, 'extrato.xlsx'), ativos = path.join(base, 'Ativos 31-03.xls')
  writeFileSync(conta, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))
  writeFileSync(ativos, construirAtivosSintetico())
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles([conta, ativos])
  await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(2)
}

/** Resultado de cada leitura pelo IPC: lista lida, ou a mensagem da rejeição. */
const lerIpc = (page: Page) => page.evaluate(async () => {
  const tentar = async (f: () => Promise<unknown[]>) => { try { return { ok: true, n: (await f()).length } } catch (e) { return { ok: false, msg: String((e as Error).message) } } }
  return {
    movimentacoes: await tentar(() => window.aureon.movimentacoes.listar()),
    posicoes: await tentar(() => window.aureon.patrimonio.listarPosicoes()),
    receitas: await tentar(() => window.aureon.patrimonio.listarReceitas())
  }
})

const contagens = (sub: string): Record<string, number> => {
  const db = new Database(dbPath(sub), { readonly: true })
  try {
    const tabelas = db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name").all() as { name: string }[]
    return Object.fromEntries(tabelas.map((t) => [t.name, (db.prepare(`select count(*) n from "${t.name}"`).get() as { n: number }).n]))
  } finally { db.close() }
}

test('falha de leitura: IPC rejeita com código estável, UI declara erro com nova tentativa, recupera sem alterar dados', async () => {
  test.setTimeout(180_000)
  // O caminho de FALHA é exercitado sem o cache de leituras (com ele, uma leitura já feita na mesma geração não volta ao banco). O caso com cache ligado vem abaixo.
  const app = await lancar('falha', { AUREON_CACHE_LEITURAS: 'desligado' })
  let antesJson = ''
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1440, height: 900 })
    await importar(page)

    // Linha de base: há movimentações e posições.
    const base0 = await lerIpc(page)
    expect(base0.movimentacoes).toMatchObject({ ok: true })
    expect((base0.movimentacoes as { n: number }).n).toBeGreaterThan(0)
    expect((base0.posicoes as { n: number }).n).toBeGreaterThan(0)
    antesJson = JSON.stringify(await page.evaluate(() => window.aureon.movimentacoes.listar()))
    await irParaMovimentacoes(page)
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()

    // Falha ligada: as três leituras REJEITAM com o código estável, sem repassar SQL nem a mensagem original.
    await falha(app, true)
    const comFalha = await lerIpc(page)
    for (const leitura of Object.values(comFalha)) {
      expect(leitura.ok).toBe(false)
      expect((leitura as { msg: string }).msg).toContain('AUREON_LEITURA_INDISPONIVEL')
      expect((leitura as { msg: string }).msg).not.toMatch(/qa-read-fault|payload_json|entidade_definitiva/)
    }

    // Movimentações: erro explícito, nunca o estado vazio nem a sugestão de importar.
    await page.getByTestId('nav-home').click()
    await irParaMovimentacoes(page)
    const erro = page.getByTestId('movimentacoes-erro')
    await expect(erro).toBeVisible()
    await expect(page.getByText('Nenhuma movimentação organizada ainda.', { exact: true })).toHaveCount(0)
    await expect(page.getByTestId('movimentacoes-vazio')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('qa001-movimentacoes-erro.png') })

    // Patrimônio no mesmo estado de falha: erro explícito, nunca "Nenhuma posição ou provento confirmado ainda".
    await irParaPatrimonio(page)
    await expect(page.getByTestId('patrimonio-erro')).toBeVisible()
    await expect(page.getByTestId('patrimonio-vazio')).toHaveCount(0)

    // Recuperação: falha desligada → "Tentar novamente" relê e a lista volta, idêntica.
    await falha(app, false)
    await page.getByTestId('patrimonio-erro-tentar').click()
    await expect(page.getByTestId('patrimonio-erro')).toHaveCount(0)
    await falha(app, true)
    await irParaMovimentacoes(page)
    await expect(page.getByTestId('movimentacoes-erro')).toBeVisible()
    await falha(app, false)
    await page.getByTestId('movimentacoes-erro-tentar').click()
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
    await expect(page.getByTestId('movimentacoes-erro')).toHaveCount(0)
    expect(JSON.stringify(await page.evaluate(() => window.aureon.movimentacoes.listar()))).toBe(antesJson)
  } finally {
    await app.close()
  }
  // A falha não alterou nada: reabrir o mesmo banco lê exatamente o mesmo conteúdo.
  const antes = contagens('falha')
  const app2 = await lancar('falha')
  try {
    const page = await app2.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    expect(JSON.stringify(await page.evaluate(() => window.aureon.movimentacoes.listar()))).toBe(antesJson)
  } finally { await app2.close() }
  expect(contagens('falha')).toEqual(antes)
})

test('com o cache de leituras ligado: falha em leitura não guardada rejeita, nunca é guardada; leitura já guardada devolve o MESMO dado, nunca vazio', async () => {
  test.setTimeout(180_000)
  const preparo = await lancar('cache')
  try {
    const page = await preparo.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await importar(page)
  } finally { await preparo.close() }
  const app = await lancar('cache') // processo novo: cache vazio
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByTestId('nav-home')).toBeVisible()
    const listar = () => page.evaluate(async () => { try { return { ok: true, json: JSON.stringify(await window.aureon.movimentacoes.listar()) } } catch (e) { return { ok: false, json: String((e as Error).message) } } })
    await falha(app, true)
    const semGuardado = await listar()
    expect(semGuardado.ok).toBe(false)
    expect(semGuardado.json).toContain('AUREON_LEITURA_INDISPONIVEL')
    await falha(app, false)
    const boa = await listar() // a falha não foi guardada
    expect(boa.ok).toBe(true)
    expect(boa.json).not.toBe('[]')
    await falha(app, true)
    expect(await listar()).toEqual(boa) // mesma geração: o dado verdadeiro, nunca vazio nem zero
    await falha(app, false)
  } finally { await app.close() }
})

test('consulta legitimamente vazia continua "Nenhuma movimentação organizada ainda", sem aviso de erro', async () => {
  test.setTimeout(90_000)
  const app = await lancar('vazio')
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    expect(await lerIpc(page)).toEqual({ movimentacoes: { ok: true, n: 0 }, posicoes: { ok: true, n: 0 }, receitas: { ok: true, n: 0 } })
    await irParaMovimentacoes(page)
    await expect(page.getByText('Nenhuma movimentação organizada ainda.', { exact: true })).toBeVisible()
    await expect(page.getByTestId('movimentacoes-erro')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
