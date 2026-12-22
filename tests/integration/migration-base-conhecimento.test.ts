import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import BetterSqlite3 from 'better-sqlite3'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkForeignKeys, checkIntegrity } from '../../app/persistence/database.js'
import { runMigrations, runMigrationsParcialSomenteParaTestes } from '../../app/persistence/migrations.js'

/**
 * Migration 49 — base de conhecimento. Aditiva e idempotente sobre um banco do build anterior (v48) com dados reais de classificação
 * nada existente é alterado ou apagado, as colunas de proveniência nascem NULAS e o histórico da base é append-only.
 */
let pasta: string
let sqlite: BetterSqlite3.Database

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-migration-49-'))
  sqlite = new BetterSqlite3(path.join(pasta, 'descartavel.db'))
  sqlite.pragma('foreign_keys = ON')
})
afterEach(() => {
  sqlite.close()
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const colunas = (t: string) => (sqlite.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name)
const tabelas = () => (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name)

function semearClassificacaoExistente(): number {
  const agora = '2026-01-01T00:00:00.000Z'
  sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run('doc-anterior', agora, 'anterior.pdf')
  const proc = Number(sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run('doc-anterior', agora).lastInsertRowid)
  const reg = Number(sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid)
  const id = Number(sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', -1234, '{}', ?, 2026, 1)").run(item, agora).lastInsertRowid)
  sqlite.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, categoria, subcategoria, origem, versao, atualizado_em) VALUES (?, 'Casa', 'Manutenção', 'manual', 1, ?)").run(id, agora)
  return id
}

describe('migration 49 — base de conhecimento', () => {
  it('migra v48 para v49 de forma aditiva: classificação existente intacta, tabelas novas e proveniência nula', () => {
    expect(runMigrationsParcialSomenteParaTestes(sqlite, 48)).toBe(48)
    const id = semearClassificacaoExistente()
    const antes = sqlite.prepare('SELECT categoria, subcategoria, origem, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id)

    expect(runMigrations(sqlite)).toBe(73)
    expect(tabelas()).toEqual(expect.arrayContaining(['base_conhecimento_versao', 'base_conhecimento_ativa', 'base_conhecimento_historico', 'base_regra', 'base_taxonomia', 'base_mapeamento', 'base_equivalencia']))
    expect(colunas('classificacao_financeira')).toEqual(expect.arrayContaining(['regra_base_id', 'regra_base_versao']))
    expect(sqlite.prepare('SELECT categoria, subcategoria, origem, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id)).toEqual(antes)
    expect(sqlite.prepare('SELECT regra_base_id, regra_base_versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id)).toEqual({ regra_base_id: null, regra_base_versao: null })
    for (const t of ['base_conhecimento_versao', 'base_regra', 'base_taxonomia', 'base_mapeamento', 'base_equivalencia', 'base_conhecimento_historico']) expect((sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n).toBe(0)
    expect(checkIntegrity(sqlite)).toEqual({ ok: true, detail: 'ok' })
    expect(checkForeignKeys(sqlite)).toEqual({ ok: true, detail: 'ok' })
  })

  it('é idempotente (registro em schema_migrations) e tolera as colunas já existentes', () => {
    expect(runMigrations(sqlite)).toBe(73)
    expect(runMigrations(sqlite)).toBe(73)
    expect((sqlite.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE version = 49').get() as { n: number }).n).toBe(1)
    // reaplicar o corpo sobre um esquema que já tem as colunas nunca trava: simula banco que já recebeu parte da migration
    sqlite.prepare('DELETE FROM schema_migrations WHERE version = 49').run()
    expect(runMigrations(sqlite)).toBe(73)
  })

  it('o histórico da base é append-only e o ponteiro só admite a linha 1', () => {
    runMigrations(sqlite)
    sqlite.prepare("INSERT INTO base_conhecimento_historico (acao, versao_anterior, versao_nova, hash_conteudo, backup_arquivo, alterado_em) VALUES ('instalar', NULL, 1, NULL, NULL, '2026-01-01T00:00:00.000Z')").run()
    expect(() => sqlite.prepare("UPDATE base_conhecimento_historico SET acao = 'reverter'").run()).toThrow(/historico-imutavel/)
    expect(() => sqlite.prepare('DELETE FROM base_conhecimento_historico').run()).toThrow(/historico-imutavel/)
    expect(() => sqlite.prepare("INSERT INTO base_conhecimento_ativa (id, versao, alterada_em) VALUES (2, NULL, '2026-01-01T00:00:00.000Z')").run()).toThrow()
    expect(() => sqlite.prepare("INSERT INTO base_conhecimento_versao (versao, hash_conteudo, esquema, instalada_em, conflitos_json, resumo_json) VALUES (1, 'curto', 1, 'x', '[]', '{}')").run()).toThrow()
  })
})
