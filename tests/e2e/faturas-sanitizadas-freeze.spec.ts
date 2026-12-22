import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import officeCrypto from 'officecrypto-tool'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { faturaItauPdf } from '../integration/helpers-escopo-fatura.js'
import { irParaFinanceiro, parcelaDespesas } from './helpers-navegacao.js'
import { abrirPendencia } from './helpers-pendencias.js'

// Nenhum corpus/cofre real. Decisões são feitas somente pelos controles da UI;
// SQL somente verifica persistência e injeta lock de leitura no banco descartável.
let dir: string
let dbPath: string
let app: ElectronApplication | undefined
let page: Page
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-freeze-sanitizado-'))
  dbPath = path.join(dir, 'aureon.db')
})
test.afterEach(async () => {
  if (app) { await app.close(); app = undefined }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function abrir(itauAtivo = false) {
  app = await electron.launch({
    args: [path.resolve('dist-electron/main/index.js')],
    env: {
      ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath,
      LOCALAPPDATA: path.join(dir, 'local'), APPDATA: path.join(dir, 'roaming'),
      AUREON_FILTRO_VIGENCIA_ITAU: itauAtivo ? 'ativo' : '',
      AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: itauAtivo ? 'ativo' : ''
    }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
}
async function fechar() { await app!.close(); app = undefined }
function arquivo(nome: string, bytes: Uint8Array) {
  const p = path.join(dir, nome)
  writeFileSync(p, bytes)
  return p
}
function consultar(sql: string) {
  const db = new Database(dbPath, { readonly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}
const fatos = () => consultar('SELECT id FROM entidade_definitiva ORDER BY id')
async function importar(caminho: string, esperado: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  // (Fase funcional pós-auditoria) o resultado da importação agora vive na sessão e sobrevive à navegação: o mesmo arquivo reimportado
  // depois de cadastrar a senha aparece como uma NOVA tentativa — o desfecho verificado é o da mais recente.
  const item = page.getByTestId('documento-item').filter({ hasText: path.basename(caminho) }).last()
  await expect(item.getByTestId('documento-estado')).toContainText(esperado, { timeout: 30_000 })
  return item
}
async function credencialC6(senha: string) {
  await page.getByTestId('nav-configuracoes').click()
  await page.getByTestId('config-aba-senhas').click() // Seções em abas
  await page.getByTestId('credencial-c6Fatura-input').fill(senha)
  await page.getByTestId('credencial-c6Fatura-salvar').click()
  await expect(page.getByTestId('credencial-c6Fatura-estado')).toHaveText('Cadastrada')
}
async function pendencias(id: Parameters<typeof abrirPendencia>[1] = 'c6') {
  await page.getByTestId('nav-home').click()
  await abrirPendencia(page, id)
}
async function declararC6(mes: number) {
  await pendencias()
  await page.locator('[data-testid^="fatura-c6-pendente-"]').first().locator('input[type="checkbox"]').check()
  await page.getByTestId('fatura-c6-input-mes').fill(String(mes))
  await page.getByTestId('fatura-c6-input-ano').fill('2027')
  await page.getByTestId('fatura-c6-confirmar').click()
  await expect(page.getByTestId('fatura-c6-pendentes')).not.toBeVisible()
  await expect(page.getByTestId('fatura-c6-decisoes-ativas')).toContainText(`0${mes}/2027`)
}

/** O lote terminou com recusa por senha, então o aviso central aparece e bloqueia a tela; a pessoa escolhe "Cadastrar depois" e segue. */
async function adiarAviso(alvo: Page) {
  await alvo.getByTestId('aviso-protegidos-depois').click({ timeout: 30_000 })
  await expect(alvo.getByTestId('aviso-protegidos')).toHaveCount(0)
}

const MARCO = { ano: 2026, mes: 3 }

test('C6 sanitizado: credencial, mês pelo vencimento, reabertura e nenhum fato fabricado', async () => {
  test.setTimeout(120_000)
  const senha = randomBytes(24).toString('hex')
  const bytes = await construirFaturaC6Sintetica({ linhas: [{ ...LINHA_UNICA, valorReais: 20 }] })
  const protegido = arquivo('documento.xlsx', new Uint8Array(officeCrypto.encrypt(Buffer.from(bytes), { password: senha })))
  await abrir()
  await importar(protegido, 'Não foi possível acessar a credencial')
  await adiarAviso(page)
  expect(fatos()).toHaveLength(0)
  await credencialC6(randomBytes(24).toString('hex'))
  await page.getByTestId('aviso-senha-incorreta-depois').click({ timeout: 30_000 }) // A senha salva foi tentada sozinha e não abriu
  await expect(page.getByTestId('aviso-senha-incorreta')).toHaveCount(0)
  await importar(protegido, 'Não foi possível abrir este documento protegido')
  await adiarAviso(page)
  expect(fatos()).toHaveLength(0)
  await credencialC6(senha)
  await importar(protegido, 'Fatura de cartão C6')
  expect(fatos()).toHaveLength(1)
  const originais = fatos()
  // O mês da fatura C6 vem do vencimento derivado único — não há pergunta em Pendências e nenhuma decisão humana é gravada.
  // A declaração humana (que prevalece sobre o vencimento) é coberta em integração; a tela de "Alterar mês" é um acompanhamento da F11.
  await page.getByTestId('nav-home').click()
  await page.getByTestId('nav-pendencias').click()
  await expect(page.getByTestId('pc-cartao-c6')).toHaveCount(0)
  await expect(page.getByTestId('fatura-c6-pendentes')).toHaveCount(0)
  expect(consultar('SELECT estado FROM c6_fatura_competencia_decisao')).toEqual([])
  await irParaFinanceiro(page)
  await expect(page.getByTestId('financeiro-mes-atual')).toBeVisible()
  expect(await parcelaDespesas(page, MARCO, 'compraFaturaC6')).toEqual({ quantidade: 1, total: '20.00' })
  expect(fatos()).toEqual(originais)
  await fechar()
  await abrir()
  await irParaFinanceiro(page)
  expect(await parcelaDespesas(page, MARCO, 'compraFaturaC6')).toEqual({ quantidade: 1, total: '20.00' })
  expect(consultar('SELECT estado FROM c6_fatura_competencia_decisao')).toEqual([])
  expect(fatos()).toEqual(originais)
})

test('Itaú sanitizado: revisão, escolha pela UI, competência documental gated, reabertura, falha de leitura e revogação', async () => {
  test.setTimeout(150_000)
  const compras = [{ data: '05/02', estabelecimento: 'LOJA TESTE', valor: '10,00' }]
  const a = arquivo('a.pdf', faturaItauPdf({ compras }))
  // Conteúdo DIVERGENTE: versões idênticas ou contidas resolvem sozinhas e não pedem escolha; só a divergência mantém a decisão humana.
  const b = arquivo('b.pdf', faturaItauPdf({ compras: [{ data: '06/02', estabelecimento: 'LOJA TESTE DOIS', valor: '15,00' }], ruido: ['TESTE REEMISSAO'] }))
  await abrir(true)
  await importar(a, 'Fatura de cartão Itaú')
  await importar(b, 'Fatura de cartão Itaú')
  const originais = fatos()
  expect(originais).toHaveLength(2)
  await pendencias('itau')
  const grupo = page.locator('[data-testid^="faturas-itau-grupo-"]').first()
  await expect(grupo).toHaveAttribute('data-estado', 'em-conflito')
  await irParaFinanceiro(page)
  await expect(page.getByTestId('financeiro-vazio')).toBeVisible()
  expect(consultar('SELECT estado FROM fatura_vigencia_decisao')).toEqual([])
  await pendencias('itau')
  await grupo.locator('input[type="radio"]:not(:disabled)').first().check()
  await grupo.locator('[data-testid^="faturas-itau-confirmar-"]').click()
  await expect(grupo).toHaveAttribute('data-estado', 'decidido')
  expect(consultar('SELECT estado FROM fatura_vigencia_decisao')).toEqual([{ estado: 'ativa' }])
  expect(fatos()).toEqual(originais)
  await irParaFinanceiro(page)
  await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026')
  const escolhida = await parcelaDespesas(page, MARCO, 'compraFaturaItau')
  expect(escolhida.quantidade).toBe(1) // só a versão escolhida soma
  expect(['10.00', '15.00']).toContain(escolhida.total)
  await fechar()
  await abrir(true)
  await pendencias('itau')
  const reaberto = page.locator('[data-testid^="faturas-itau-grupo-"]').first()
  await expect(reaberto).toHaveAttribute('data-estado', 'decidido')
  await irParaFinanceiro(page)
  expect(await parcelaDespesas(page, MARCO, 'compraFaturaItau')).toEqual(escolhida)
  // Falha REAL de leitura, sem mock de IPC e sem modificar schema/dados.
  const bloqueio = new Database(dbPath)
  try {
    bloqueio.exec('BEGIN EXCLUSIVE')
    // O lock também bloqueia o ACK do clique enquanto o main esgota os busy-timeouts SQLite.
    await abrirPendencia(page, 'itau', { timeout: 120_000 })
    await expect(page.getByTestId('faturas-itau-erro')).toContainText('Isso não significa que não haja nenhuma pendência', { timeout: 60_000 })
    await expect(page.locator('[data-testid^="faturas-itau-confirmar-"]')).toHaveCount(0)
  } finally { bloqueio.exec('ROLLBACK'); bloqueio.close() }
  expect(fatos()).toEqual(originais)
  expect(consultar('SELECT estado FROM fatura_vigencia_decisao')).toEqual([{ estado: 'ativa' }])
  await page.getByTestId('faturas-itau-tentar-de-novo').click()
  await expect(reaberto).toHaveAttribute('data-estado', 'decidido')
  await reaberto.locator('[data-testid^="faturas-itau-revogar-"]').click()
  await reaberto.locator('[data-testid^="faturas-itau-confirmar-revogacao-"]').click()
  await expect(reaberto).not.toHaveAttribute('data-estado', 'decidido')
  expect(consultar('SELECT estado FROM fatura_vigencia_decisao')).toEqual([{ estado: 'revogada' }])
  await irParaFinanceiro(page)
  await expect(page.getByTestId('financeiro-vazio')).toBeVisible()
  expect(fatos()).toEqual(originais)
  await fechar()
  await abrir(false) // Regime atual sem gates: não inventa competência mensal por escolha humana.
  await irParaFinanceiro(page)
  await expect(page.getByTestId('financeiro-vazio-compras-sem-competencia')).toBeVisible()
})
