import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import BetterSqlite3 from 'better-sqlite3'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkForeignKeys, checkIntegrity } from '../../app/persistence/database.js'
import { runMigrations, runMigrationsParcialSomenteParaTestes } from '../../app/persistence/migrations.js'

let pasta: string
let sqlite: BetterSqlite3.Database

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-migration-27-'))
  sqlite = new BetterSqlite3(path.join(pasta, 'descartavel.db'))
  sqlite.pragma('foreign_keys = ON')
})

afterEach(() => {
  sqlite.close()
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function tabelas(): string[] {
  return (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name)
}

// A migration 46 acrescentou colunas NULAS de exclusão lógica (excluida_em/excluido_em): os fatos existentes ficam idênticos; só a coluna nova aparece.
const semExclusao = (v: unknown) => JSON.parse(JSON.stringify(v, (k, val) => (k === 'excluida_em' || k === 'excluido_em' ? undefined : val)))

function semearFatoExistente(): void {
  const agora = '2026-01-01T00:00:00.000Z'
  sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run('doc-anterior', agora, 'anterior.pdf')
  const processamentoId = Number(sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'itau-fatura', 'transacoes', 1, ?)").run('doc-anterior', agora).lastInsertRowid)
  const registroId = Number(sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'itau-fatura-corrente', 0, '{}', '{}', ?)").run(processamentoId, agora).lastInsertRowid)
  const itemId = Number(sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-fatura-itau', '{}', ?)").run(registroId, agora).lastInsertRowid)
  sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', 1234, '{}', ?, 2026, 1)").run(itemId, agora)
}

describe('migration 27 — OCR assistido', () => {
  it('migra v26 para v27 de forma aditiva e preserva fatos existentes', () => {
    expect(runMigrationsParcialSomenteParaTestes(sqlite, 26)).toBe(26)
    semearFatoExistente()
    const fatoAntes = sqlite.prepare('SELECT * FROM entidade_definitiva').get()

    expect(runMigrations(sqlite)).toBe(73)
    expect(tabelas()).toEqual(expect.arrayContaining(['ocr_documento', 'ocr_linha', 'ocr_decisao', 'ocr_decisao_historico', 'ocr_promocao']))
    expect(semExclusao(sqlite.prepare('SELECT * FROM entidade_definitiva').get())).toEqual(semExclusao(fatoAntes))
    expect(checkIntegrity(sqlite)).toEqual({ ok: true, detail: 'ok' })
    expect(checkForeignKeys(sqlite)).toEqual({ ok: true, detail: 'ok' })
  })

  it('é idempotente pelo registro em schema_migrations', () => {
    expect(runMigrations(sqlite)).toBe(73)
    expect(runMigrations(sqlite)).toBe(73)
    expect((sqlite.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE version = 27').get() as { n: number }).n).toBe(1)
  })

  it('reverte integralmente a migration quando uma DDL intermediária falha e permite nova tentativa', () => {
    expect(runMigrationsParcialSomenteParaTestes(sqlite, 26)).toBe(26)
    sqlite.exec('CREATE TABLE ocr_linha (coluna_incompativel TEXT)')

    expect(() => runMigrations(sqlite)).toThrow()
    expect((sqlite.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE version = 27').get() as { n: number }).n).toBe(0)
    expect(tabelas()).not.toContain('ocr_documento')
    expect(tabelas()).not.toContain('ocr_decisao')
    expect(tabelas()).not.toContain('ocr_decisao_historico')
    expect(tabelas()).not.toContain('ocr_promocao')

    sqlite.exec('DROP TABLE ocr_linha')
    expect(runMigrations(sqlite)).toBe(73)
    expect(checkIntegrity(sqlite).ok).toBe(true)
    expect(checkForeignKeys(sqlite).ok).toBe(true)
  })
})
