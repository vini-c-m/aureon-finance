import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import BetterSqlite3 from 'better-sqlite3'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkForeignKeys, checkIntegrity } from '../../app/persistence/database.js'
import { runMigrations, runMigrationsParcialSomenteParaTestes } from '../../app/persistence/migrations.js'

/**
 * Migration 50 — prova documental de transferência própria. Aditiva sobre um banco do build anterior (v45, o da instalação já entregue)
 * o caminho 45→50 atravessa as migrations 46–49 (escopo, base de conhecimento) sem alterar nada que já existe; as tabelas novas nascem vazias,
 * recusam nome em claro (só HMAC de 64 hex) e a reaplicação é segura.
 */
let pasta: string
let sqlite: BetterSqlite3.Database

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-migration-50-'))
  sqlite = new BetterSqlite3(path.join(pasta, 'descartavel.db'))
  sqlite.pragma('foreign_keys = ON')
})
afterEach(() => {
  sqlite.close()
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const tabelas = () => (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name)

function semearDecisaoManual(): number {
  const agora = '2026-01-01T00:00:00.000Z'
  sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run('doc-anterior', agora, 'anterior.pdf')
  const proc = Number(sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run('doc-anterior', agora).lastInsertRowid)
  const reg = Number(sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid)
  const id = Number(sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', -9876, '{}', ?, 2026, 1)").run(item, agora).lastInsertRowid)
  sqlite.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, categoria, subcategoria, origem, versao, atualizado_em) VALUES (?, 'Casa', 'Manutenção', 'manual', 1, ?)").run(id, agora)
  return id
}

describe('migration 50 — prova de transferência própria', () => {
  it('migra do build entregue (v45) até v51 de forma aditiva: decisão manual intacta, tabelas novas vazias, integridade ok', () => {
    expect(runMigrationsParcialSomenteParaTestes(sqlite, 45)).toBe(45)
    const id = semearDecisaoManual()
    const antes = sqlite.prepare('SELECT categoria, subcategoria, origem, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id)
    const valorAntes = sqlite.prepare('SELECT valor_principal_centavos AS v FROM entidade_definitiva WHERE id = ?').get(id)

    expect(runMigrations(sqlite)).toBe(73)
    expect(tabelas()).toEqual(expect.arrayContaining(['titular_documental_variante', 'transferencia_propria_prova', 'base_conhecimento_versao']))
    expect(sqlite.prepare('SELECT categoria, subcategoria, origem, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id)).toEqual(antes)
    expect(sqlite.prepare('SELECT valor_principal_centavos AS v FROM entidade_definitiva WHERE id = ?').get(id)).toEqual(valorAntes)
    for (const t of ['titular_documental_variante', 'transferencia_propria_prova']) expect((sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n).toBe(0)
    expect(checkIntegrity(sqlite)).toEqual({ ok: true, detail: 'ok' })
    expect(checkForeignKeys(sqlite)).toEqual({ ok: true, detail: 'ok' })
  })

  it('é idempotente e tolera reaplicação do corpo', () => {
    expect(runMigrations(sqlite)).toBe(73)
    expect(runMigrations(sqlite)).toBe(73)
    sqlite.prepare('DELETE FROM schema_migrations WHERE version = 50').run()
    expect(runMigrations(sqlite)).toBe(73)
    expect((sqlite.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE version = 50').get() as { n: number }).n).toBe(1)
  })

  it('só aceita fingerprint (64 hex): nome em claro é recusado; prova exige entidade existente e tipo conhecido', () => {
    runMigrations(sqlite)
    const hmac = 'a'.repeat(64)
    sqlite.prepare('INSERT INTO titular_documental_variante (conta_id, variante_hmac, completa) VALUES (?, ?, 1)').run(hmac, hmac)
    expect(() => sqlite.prepare('INSERT INTO titular_documental_variante (conta_id, variante_hmac, completa) VALUES (?, ?, 1)').run(hmac, 'nome em claro')).toThrow()
    expect(() => sqlite.prepare('INSERT INTO titular_documental_variante (conta_id, variante_hmac, completa) VALUES (?, ?, 1)').run('conta', hmac)).toThrow()
    expect(() =>
      sqlite.prepare("INSERT INTO transferencia_propria_prova (entidade_definitiva_id, prova, titular_conta_id, par_referencia, calculada_em) VALUES (999, 'btg', ?, 'x', '2026-01-01')").run(hmac)
    ).toThrow() // entidade inexistente
    const id = semearDecisaoManual()
    expect(() =>
      sqlite.prepare("INSERT INTO transferencia_propria_prova (entidade_definitiva_id, prova, titular_conta_id, par_referencia, calculada_em) VALUES (?, 'por-nome', ?, 'x', '2026-01-01')").run(id, hmac)
    ).toThrow() // tipo de prova desconhecido
    sqlite.prepare("INSERT INTO transferencia_propria_prova (entidade_definitiva_id, prova, titular_conta_id, par_referencia, calculada_em) VALUES (?, 'btg', ?, 'x', '2026-01-01')").run(id, hmac)
  })
})
