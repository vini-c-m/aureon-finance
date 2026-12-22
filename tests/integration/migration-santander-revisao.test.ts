import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import BetterSqlite3 from 'better-sqlite3'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkForeignKeys, checkIntegrity, closeDatabase, openDatabase } from '../../app/persistence/database.js'
import { runMigrations, runMigrationsParcialSomenteParaTestes } from '../../app/persistence/migrations.js'
import { carregarDocumentoRevisavel } from '../../app/persistence/repositorio-revisao-santander.js'

/**
 * Migration 34 (revisão assistida Santander): só cria tabelas novas. Provada em CÓPIA descartável de um banco com o esquema anterior (v33) já
 * populado com uma fatura Santander retida e fatos incorporados: o original nunca é tocado (hash do arquivo idêntico), a cópia migra, nenhum dado
 * existente muda, o documento antigo (sem a evidência da revisão) segue como estava, e a migration é idempotente e atômica.
 */
let pasta: string
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-migration-34-'))
})
afterEach(() => {
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })
})

const sha = (arquivo: string) => createHash('sha256').update(readFileSync(arquivo)).digest('hex')
const AGORA = '2026-01-01T00:00:00.000Z'

/** Banco v33 (esquema anterior) com uma fatura Santander retida por divergência (importada antes da 5E) e uma fatura Santander incorporada normalmente. */
function criarBancoV33(arquivo: string): void {
  const sqlite = new BetterSqlite3(arquivo)
  sqlite.pragma('foreign_keys = ON')
  expect(runMigrationsParcialSomenteParaTestes(sqlite, 33)).toBe(33)
  const doc = (id: string, nome: string) => sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(id, AGORA, nome)
  const proc = (id: string) => Number(sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'santander-fatura', 'unica', 1, ?)").run(id, AGORA).lastInsertRowid)
  const registro = (p: number, tipo: string, ordem: number, payload: unknown) => Number(sqlite.prepare('INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, ?, ?, ?, ?, ?)').run(p, tipo, ordem, JSON.stringify({ pagina: 1, coluna: 'esquerda', indiceLinha: ordem + 1 }), JSON.stringify(payload), AGORA).lastInsertRowid)
  const lancamento = (valor: number) => ({ natureza: 'compra', secaoOriginal: 'despesas', titularObservado: 'PESSOA A', cartaoObservado: '1111 XXXX XXXX 1111', produtoObservado: null, dataOriginal: '06/03', descricaoOriginal: 'LOJA', parcela: null, valorReais: valor, valorDolares: null, internacional: false, textoValorReaisOriginal: String(valor), textoValorDolaresOriginal: null })
  const resumo = { despesasBrasil: 999, despesasExterior: 0, pagamentos: 0, creditos: 0 }

  // Retida (divergente), importada ANTES da 5E: sem cartaoPorOrdemDeLeitura. Nenhuma proposta.
  doc('a'.repeat(64), 'retida-antiga.pdf')
  const pRetida = proc('a'.repeat(64))
  registro(pRetida, 'santander-fatura-documento', 0, { titularObservado: 'PESSOA A', produtoObservado: null, cartaoObservado: '1111 XXXX XXXX 1111', vencimentoOriginal: '10/03/2026', cobertura: null, fechamentoOriginal: null, resumoDeclarado: resumo, reconciliacaoLancamentos: 'divergente' })
  registro(pRetida, 'santander-fatura-lancamento', 0, lancamento(100))

  // Incorporada normalmente (concilia): registro + item + fato.
  doc('b'.repeat(64), 'conciliada.pdf')
  const pOk = proc('b'.repeat(64))
  registro(pOk, 'santander-fatura-documento', 0, { titularObservado: 'PESSOA A', produtoObservado: null, cartaoObservado: '1111 XXXX XXXX 1111', vencimentoOriginal: '15/04/2026', cobertura: null, fechamentoOriginal: null, resumoDeclarado: { ...resumo, despesasBrasil: 50 }, reconciliacaoLancamentos: 'exata' })
  const r = registro(pOk, 'santander-fatura-lancamento', 0, lancamento(50))
  const item = Number(sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-fatura-santander', ?, ?)").run(r, JSON.stringify({ natureza: 'compra', titularObservado: 'PESSOA A', cartaoObservado: '1111 XXXX XXXX 1111', produtoObservado: null, dataOriginal: '06/03', descricao: 'LOJA', parcela: null, valorReais: 50, valorDolares: null, internacional: false }), AGORA).lastInsertRowid)
  sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', 5000, '{}', ?, NULL, NULL)").run(item, AGORA)
  sqlite.close()
}

const TABELAS_ANTIGAS = ['documento_fisico', 'documento_processamento', 'registro_extraido', 'item_proposto', 'entidade_definitiva']
// A migration 46 acrescentou colunas NULAS de exclusão lógica (excluida_em/excluido_em): os fatos existentes ficam idênticos; só a coluna nova aparece.
const semExclusao = (v: unknown) => JSON.parse(JSON.stringify(v, (k, val) => (k === 'excluida_em' || k === 'excluido_em' ? undefined : val)))
const dump = (sqlite: BetterSqlite3.Database) => semExclusao(Object.fromEntries(TABELAS_ANTIGAS.map((t) => [t, sqlite.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()])))
const NOVAS = ['santander_revisao_decisao', 'santander_revisao_decisao_historico', 'santander_revisao_promocao']

describe('migration 34 — cópia descartável de um banco v33', () => {
  it('migra a CÓPIA para v34 sem tocar o original e sem alterar nenhum dado existente', async () => {
    const original = path.join(pasta, 'original-v33.db')
    criarBancoV33(original)
    const hashOriginal = sha(original)
    const consulta = new BetterSqlite3(original, { readonly: true })
    const antes = dump(consulta)
    expect((consulta.prepare('SELECT MAX(version) v FROM schema_migrations').get() as { v: number }).v).toBe(33)
    expect((consulta.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'santander_revisao%'").get() as { n: number }).n).toBe(0)
    consulta.close()

    const copia = path.join(pasta, 'copia.db')
    copyFileSync(original, copia)
    const aberta = openDatabase(copia) // roda as migrations pendentes NA CÓPIA
    try {
      expect(aberta.migrationVersion).toBe(73)
      expect(dump(aberta.sqlite)).toEqual(antes) // nenhuma linha existente mudou
      for (const t of NOVAS) expect((aberta.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n).toBe(0)
      expect(checkIntegrity(aberta.sqlite)).toEqual({ ok: true, detail: 'ok' })
      expect(checkForeignKeys(aberta.sqlite)).toEqual({ ok: true, detail: 'ok' })
      // O documento retido ANTES da 5E não tem a evidência da revisão: continua como estava (não elegível), sem reprocessamento.
      expect(await carregarDocumentoRevisavel(aberta.db, 'a'.repeat(64))).toBeNull()
      expect((aberta.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n).toBe(1)
    } finally {
      await closeDatabase(aberta)
      if (aberta.sqlite.open) aberta.sqlite.close()
    }
    expect(sha(original)).toBe(hashOriginal) // o original nunca foi aberto para escrita
    expect(existsSync(`${original}-journal`)).toBe(false)
  })

  it('é idempotente: reabrir a cópia migrada não reaplica nem altera nada', async () => {
    const original = path.join(pasta, 'original-v33.db')
    criarBancoV33(original)
    const copia = path.join(pasta, 'copia.db')
    copyFileSync(original, copia)
    const primeira = openDatabase(copia)
    const depoisDaPrimeira = dump(primeira.sqlite)
    const aplicadas = (primeira.sqlite.prepare('SELECT COUNT(*) n FROM schema_migrations').get() as { n: number }).n
    await closeDatabase(primeira)
    if (primeira.sqlite.open) primeira.sqlite.close()
    const segunda = openDatabase(copia)
    try {
      expect(segunda.migrationVersion).toBe(73)
      expect(dump(segunda.sqlite)).toEqual(depoisDaPrimeira)
      expect((segunda.sqlite.prepare('SELECT COUNT(*) n FROM schema_migrations').get() as { n: number }).n).toBe(aplicadas)
      expect((segunda.sqlite.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE version = 34').get() as { n: number }).n).toBe(1)
    } finally {
      await closeDatabase(segunda)
      if (segunda.sqlite.open) segunda.sqlite.close()
    }
  })

  it('é atômica: se uma DDL falha, nada da migration 34 fica e uma nova tentativa funciona', () => {
    const arquivo = path.join(pasta, 'v33.db')
    criarBancoV33(arquivo)
    const sqlite = new BetterSqlite3(arquivo)
    sqlite.pragma('foreign_keys = ON')
    try {
      sqlite.exec('CREATE TABLE santander_revisao_decisao_historico (coluna_incompativel TEXT)')
      expect(() => runMigrations(sqlite)).toThrow()
      expect((sqlite.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE version = 34').get() as { n: number }).n).toBe(0)
      const nomes = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
      expect(nomes).not.toContain('santander_revisao_decisao')
      expect(nomes).not.toContain('santander_revisao_promocao')
      expect(dump(sqlite).entidade_definitiva).toHaveLength(1) // dados existentes intactos
      sqlite.exec('DROP TABLE santander_revisao_decisao_historico')
      expect(runMigrations(sqlite)).toBe(73)
      expect(checkIntegrity(sqlite).ok).toBe(true)
      expect(checkForeignKeys(sqlite).ok).toBe(true)
    } finally {
      sqlite.close()
    }
  })
})
