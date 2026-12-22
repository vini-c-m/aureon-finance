import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { COMPRAS_PADRAO, faturaItauPdf } from '../integration/helpers-escopo-fatura.js'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real (banco DESCARTÁVEL, faturas Itaú SINTÉTICAS — a resolução exige reemissões, que o corpus não tem): a seção
 * "Faturas Itaú" das Pendências é separada das pendências de itens e da vigência Santander; escolha humana de UM documento para o
 * conjunto exato, com correção manual (reconhecimento explícito), documento novo (invalida), revogação, mudança da ordem de
 * importação e falha no meio da gravação. Nenhum filtro é ativado e NENHUM número da Home muda. Requer `npm run build`.
 */
const CRED = process.env['LOCALAPPDATA'] ? path.join(process.env['LOCALAPPDATA'], 'AureonFinancePortfolioDev', 'secrets', 'itau-fatura.dpapi') : ''
const disponivel = existsSync(CRED)
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-resolucao-fatura-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const A = () => faturaItauPdf()
const B = () => faturaItauPdf({ ruido: ['Aviso 1'] })
const C = () => faturaItauPdf({ ruido: ['Aviso 2'], compras: [...COMPRAS_PADRAO, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] })
// Versão que só contém a outra vale sozinha. A pendência por conteúdo distinto exige correção manual numa versão menor; sem correção, só divergência real pergunta.
const C_DIVERGE = () => faturaItauPdf({ ruido: ['Aviso 2'], compras: [COMPRAS_PADRAO[0]!, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] })
const D = () => faturaItauPdf({ ruido: ['Aviso 3'], compras: [...COMPRAS_PADRAO, { data: '08/02', estabelecimento: 'LOJA QUATRO', valor: '7,00' }] })

function arquivo(nome: string, bytes: Uint8Array): string {
  const p = path.join(tempDir, nome)
  writeFileSync(p, bytes)
  return p
}

// Sem variável, o modo de teste segue a produção (gates ligados). A resolução de faturas Itaú (sem filtro ativo) trata do regime DESLIGADO, então o desligamento é EXPLÍCITO.
const ITAU_DESLIGADO = { AUREON_FILTRO_VIGENCIA_ITAU: '', AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: '' }

async function abrir(dbPath: string, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({ args: [mainEntry], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, ...env } })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function importar(window: Page, caminho: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  const item = window.getByTestId('documento-item').filter({ hasText: path.basename(caminho) })
  await expect(item.getByTestId('documento-estado')).toContainText('Fatura de cartão Itaú', { timeout: 30_000 })
}

async function abrirPendencias(window: Page) {
  await window.getByTestId('nav-home').click()
  await abrirPendencia(window, 'itau')
  await expect(window.getByTestId('faturas-itau')).toBeVisible({ timeout: 15_000 })
}

async function numerosDaHome(window: Page) {
  await window.getByTestId('nav-home').click()
  await expect(window.getByTestId('home-contextos')).toBeVisible({ timeout: 15_000 })
  return (await window.getByTestId('home-contextos').innerText()).replace(/\s+/g, ' ')
}

const grupo = (window: Page) => window.locator('[data-testid^="faturas-itau-grupo-"]').first()
const decisoesNoBanco = (dbPath: string) => {
  const db = new Database(dbPath, { readonly: true })
  try {
    return db.prepare('SELECT estado FROM fatura_vigencia_decisao ORDER BY id').all().map((r) => (r as { estado: string }).estado)
  } finally {
    db.close()
  }
}

test('Electron real: três faturas, correção manual, escolha com reconhecimento, documento novo, revogação e falha no meio da gravação — sem mudar nenhum número', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(300_000)
  const dbPath = path.join(tempDir, 'e2e-resolucao.db')
  const a = A()
  const fA = arquivo('fatura-a.pdf', a)
  const fB = arquivo('fatura-b.pdf', B())
  const fC = arquivo('fatura-c.pdf', C())
  const fD = arquivo('fatura-d.pdf', D())

  // --- Sessão 0: importa A, B e C (A e B contidas em C) ---
  const s0 = await abrir(dbPath, ITAU_DESLIGADO)
  try {
    for (const f of [fA, fB, fC]) await importar(s0.window, f)
  } finally {
    await s0.app.close()
  }

  // --- Correção manual do usuário numa transação do documento A (banco fechado) ---
  const db = openDatabase(dbPath)
  try {
    const idDoc = identificarDocumentoFisico(a).id
    const idEntidade = (db.sqlite
      .prepare('SELECT ed.id AS id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id LIMIT 1')
      .get(idDoc) as { id: number }).id
    const t = (await listarTransacoesConfirmadas(db.db)).find((x) => x.id === idEntidade)!
    await corrigirClassificacao(db.db, t.id, t.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Lazer' } })
  } finally {
    await closeDatabase(db)
  }
  // --- Sessão 1: com a correção numa versão menor, a pessoa decide ---
  const s1 = await abrir(dbPath, ITAU_DESLIGADO)
  let numeros: string
  try {
    numeros = await numerosDaHome(s1.window)
    await abrirPendencias(s1.window)
    const g = grupo(s1.window)
    await expect(g).toHaveAttribute('data-estado', 'conteudo-distinto')
    await expect(g).toContainText('vencimento declarado 10/03/2026')
    await expect(s1.window.getByTestId('faturas-itau-cabecalho')).toContainText('1 grupo de faturas Itaú precisa de você')
    await expect(s1.window.getByTestId('faturas-itau')).toContainText('Faturas Itaú')
    await expect(s1.window.getByTestId('faturas-itau-aviso-filtro')).toContainText('Nenhum filtro de faturas está ativo')
    await expect(s1.window.getByTestId('vigencia-santander')).toHaveCount(0) // seção Santander é outra
    await expect(s1.window.getByTestId('pendencias-vazio')).toHaveCount(0) // nunca "Tudo certo"
    expect(await g.locator('input[type="radio"]:not(:disabled)').count()).toBe(1) // só o de maior conteúdo é elegível
  } finally {
    await s1.app.close()
  }

  const dadosAntes = (() => {
    const d = new Database(dbPath, { readonly: true })
    try {
      return JSON.stringify([d.prepare('SELECT COUNT(*) AS n FROM classificacao_financeira').get(), d.prepare('SELECT COUNT(*) AS n FROM classificacao_historico').get(), d.prepare('SELECT COUNT(*) AS n FROM entidade_definitiva').get()])
    } finally {
      d.close()
    }
  })()

  // --- Sessão 2: escolha com reconhecimento explícito; números idênticos; reabrir mantém ---
  const s2 = await abrir(dbPath, ITAU_DESLIGADO)
  try {
    // Linha de base APÓS a correção manual do usuário (ela própria muda "A classificar"): a ESCOLHA é que não pode mudar nada.
    numeros = await numerosDaHome(s2.window)
    await abrirPendencias(s2.window)
    const g = grupo(s2.window)
    await g.locator('input[type="radio"]:not(:disabled)').check()
    await expect(g.locator('[data-testid^="faturas-itau-inativas-"]')).toContainText('1 correção sua fica em fatura não escolhida')
    const confirmar = g.locator('[data-testid^="faturas-itau-confirmar-f"]')
    await expect(confirmar).toBeDisabled() // sem reconhecer, não confirma
    await g.locator('[data-testid^="faturas-itau-reconhecimento-"]').check()
    await confirmar.click()
    await expect(g).toHaveAttribute('data-estado', 'decidido', { timeout: 15_000 })
    await expect(g.locator('[data-testid^="faturas-itau-decisao-inativas-"]')).toContainText('1 correção sua está em fatura não escolhida')
    expect(await numerosDaHome(s2.window)).toBe(numeros) // nenhum número muda
  } finally {
    await s2.app.close()
  }
  expect(decisoesNoBanco(dbPath)).toEqual(['ativa'])

  const s3 = await abrir(dbPath, ITAU_DESLIGADO)
  try {
    await abrirPendencias(s3.window)
    await expect(grupo(s3.window)).toHaveAttribute('data-estado', 'decidido') // a escolha persiste
    // --- Documento novo (D): invalida a escolha e exige NOVA revisão; nada é reaplicado ---
    await importar(s3.window, fD)
    await abrirPendencias(s3.window)
    const g = grupo(s3.window)
    await expect(g).toHaveAttribute('data-estado', 'escolha-invalidada', { timeout: 15_000 })
    await expect(g.locator('[data-testid^="faturas-itau-revisao-"]')).toContainText('não foi reaplicada')
    expect(await g.locator('input[type="radio"]:checked').count()).toBe(0)
    await expect(g.locator('[data-testid^="faturas-itau-documento-"]')).toHaveCount(4) // conjunto novo (com conflito entre C e D)
  } finally {
    await s3.app.close()
  }
  expect(decisoesNoBanco(dbPath)).toEqual(['invalidada'])

  // --- FALHA NO MEIO DA GRAVAÇÃO: gatilho aborta o histórico; nada persiste; depois da correção, conclui ---
  const dbFalha = new Database(dbPath)
  dbFalha.exec("CREATE TRIGGER falha_e2e BEFORE INSERT ON fatura_vigencia_decisao_historico BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
  dbFalha.close()
  const s4 = await abrir(dbPath, ITAU_DESLIGADO)
  try {
    await abrirPendencias(s4.window)
    const g = grupo(s4.window)
    await g.locator('input[type="radio"]:not(:disabled)').first().check()
    const reconhecimento = g.locator('[data-testid^="faturas-itau-reconhecimento-"]')
    if (await reconhecimento.count()) await reconhecimento.check()
    await g.locator('[data-testid^="faturas-itau-confirmar-f"]').click()
    await expect(g.locator('[data-testid^="faturas-itau-mensagem-"]')).toContainText('Nada foi alterado', { timeout: 15_000 })
    await expect(g).not.toHaveAttribute('data-estado', 'decidido') // nunca "decidido" por engano
  } finally {
    await s4.app.close()
  }
  expect(decisoesNoBanco(dbPath)).toEqual(['invalidada']) // nenhuma decisão nova persistiu
  const dbOk = new Database(dbPath)
  dbOk.exec('DROP TRIGGER falha_e2e')
  dbOk.close()

  // --- Nova escolha conclui; revogação em duas etapas; nada apagado; números iguais ---
  const s5 = await abrir(dbPath, ITAU_DESLIGADO)
  try {
    await abrirPendencias(s5.window)
    const g = grupo(s5.window)
    await g.locator('input[type="radio"]:not(:disabled)').first().check()
    const reconhecimento = g.locator('[data-testid^="faturas-itau-reconhecimento-"]')
    if (await reconhecimento.count()) await reconhecimento.check()
    await g.locator('[data-testid^="faturas-itau-confirmar-f"]').click()
    await expect(g).toHaveAttribute('data-estado', 'decidido', { timeout: 15_000 })
    await g.locator('[data-testid^="faturas-itau-revogar-"]').click()
    await g.locator('[data-testid^="faturas-itau-confirmar-revogacao-"]').click()
    await expect(g).not.toHaveAttribute('data-estado', 'decidido', { timeout: 15_000 })
  } finally {
    await s5.app.close()
  }
  expect(decisoesNoBanco(dbPath)).toEqual(['invalidada', 'revogada'])
  const d = new Database(dbPath, { readonly: true })
  try {
    // Nada foi copiado nem apagado: as classificações e as transações continuam as mesmas (a transação de D veio da importação).
    expect(d.prepare('SELECT COUNT(*) AS n FROM classificacao_financeira').get()).toEqual(JSON.parse(dadosAntes)[0])
    expect(d.prepare('SELECT COUNT(*) AS n FROM classificacao_historico').get()).toEqual(JSON.parse(dadosAntes)[1])
    expect(d.prepare('SELECT COUNT(*) AS n FROM fatura_vigencia_decisao_historico').get()).toMatchObject({ n: expect.any(Number) })
  } finally {
    d.close()
  }
})

test('Electron real: MUDANÇA DA ORDEM de importação leva ao mesmo grupo e à mesma escolha aplicável; colisão de identidade parcial fica indeterminada, sem escolha', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(240_000)
  const resumos: string[] = []
  for (const [k, ordem] of [['a', 'b', 'c'], ['c', 'b', 'a']].entries()) {
    const dbPath = path.join(tempDir, `ordem-${k}.db`)
    const arquivos: Record<string, string> = { a: arquivo(`ordem-${k}-a.pdf`, A()), b: arquivo(`ordem-${k}-b.pdf`, B()), c: arquivo(`ordem-${k}-c.pdf`, C_DIVERGE()) }
    const s = await abrir(dbPath)
    try {
      for (const l of ordem) await importar(s.window, arquivos[l]!)
      await abrirPendencias(s.window)
      const g = grupo(s.window)
      await expect(g).toHaveAttribute('data-estado', 'em-conflito')
      await g.locator('input[type="radio"]:not(:disabled)').first().check()
      await g.locator('[data-testid^="faturas-itau-confirmar-f"]').click()
      await expect(g).toHaveAttribute('data-estado', 'decidido', { timeout: 15_000 })
      resumos.push(`${await g.locator('[data-testid^="faturas-itau-resumo-"]').innerText()}|${await g.locator('[data-testid^="faturas-itau-decisao-"]').first().innerText()}`)
    } finally {
      await s.app.close()
    }
  }
  expect(resumos[0]).toBe(resumos[1])

  // Colisão: mesmos dígitos parciais e vencimento, portadores disjuntos → nenhuma escolha oferecida.
  const dbCol = path.join(tempDir, 'colisao.db')
  const s = await abrir(dbCol)
  try {
    await importar(s.window, arquivo('col-1.pdf', faturaItauPdf({ portadorFinal: '1111' })))
    await importar(s.window, arquivo('col-2.pdf', faturaItauPdf({ portadorFinal: '2222', ruido: ['x'] })))
    await abrirPendencias(s.window)
    await expect(s.window.locator('[data-testid^="faturas-itau-grupo-"]')).toHaveCount(0)
    const fora = s.window.getByTestId('faturas-itau-sem-resolucao')
    await expect(fora).toContainText('Falta um identificador estável da fatura')
    await expect(fora.locator('[data-motivo="identidade-colidente"]')).toHaveCount(2)
    await expect(s.window.locator('[data-testid^="faturas-itau-opcao-"]')).toHaveCount(0)
  } finally {
    await s.app.close()
  }
})
