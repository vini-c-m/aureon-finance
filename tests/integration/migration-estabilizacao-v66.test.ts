import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import BetterSqlite3 from 'better-sqlite3'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkForeignKeys, checkIntegrity } from '../../app/persistence/database.js'
import { VERSAO_ATUAL_MIGRATIONS, runMigrations, runMigrationsParcialSomenteParaTestes } from '../../app/persistence/migrations.js'

/** As migrations 67 a 71 só criam estruturas. Um banco v66 com dados mantém cada tabela e cada linha, e a cópia feita antes continua utilizável. Banco descartável. */
let pasta: string
let sqlite: BetterSqlite3.Database

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-migration-v66-'))
  sqlite = new BetterSqlite3(path.join(pasta, 'descartavel.db'))
  sqlite.pragma('foreign_keys = ON')
})
afterEach(() => {
  if (sqlite.open) sqlite.close()
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function semear(db: BetterSqlite3.Database): void {
  const agora = '2026-01-01T00:00:00.000Z'
  db.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run('doc-v66', agora, 'sintetico.pdf')
  const proc = Number(db.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run('doc-v66', agora).lastInsertRowid)
  const reg = Number(db.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(db.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid)
  const id = Number(db.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', -1234, '{}', ?, 2026, 1)").run(item, agora).lastInsertRowid)
  db.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, categoria, subcategoria, origem, versao, atualizado_em) VALUES (?, 'Casa', 'Manutenção', 'manual', 1, ?)").run(id, agora)
}

const tabelas = (db: BetterSqlite3.Database) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name").all() as Array<{ name: string }>).map((t) => t.name)
const conteudo = (db: BetterSqlite3.Database, nomes: readonly string[]) => Object.fromEntries(nomes.map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()]))
const estrutura = (db: BetterSqlite3.Database, nomes: readonly string[]) => Object.fromEntries(nomes.map((t) => [t, (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) as { sql: string }).sql]))

describe('migração v66 → atual', () => {
  it('não altera tabela nem linha existente; as tabelas novas nascem vazias', () => {
    expect(runMigrationsParcialSomenteParaTestes(sqlite, 66)).toBe(66)
    semear(sqlite)
    const antigas = tabelas(sqlite)
    const dados = conteudo(sqlite, antigas)
    const esquema = estrutura(sqlite, antigas)

    expect(runMigrations(sqlite)).toBe(VERSAO_ATUAL_MIGRATIONS)
    expect(conteudo(sqlite, antigas)).toEqual(dados)
    expect(estrutura(sqlite, antigas)).toEqual(esquema)
    const novas = tabelas(sqlite).filter((t) => !antigas.includes(t))
    expect(novas).toEqual(expect.arrayContaining(['extrato_sobreposicao', 'extrato_sobreposicao_item', 'versao_documento_decisao']))
    for (const t of novas) expect((sqlite.prepare(`SELECT COUNT(*) n FROM "${t}"`).get() as { n: number }).n).toBe(0)
    expect(checkIntegrity(sqlite)).toEqual({ ok: true, detail: 'ok' })
    expect(checkForeignKeys(sqlite)).toEqual({ ok: true, detail: 'ok' })
  })

  it('a cópia feita antes da migração continua em v66 e migra para o mesmo resultado; reabrir não muda nada', async () => {
    runMigrationsParcialSomenteParaTestes(sqlite, 66)
    semear(sqlite)
    const antigas = tabelas(sqlite)
    const caminhoCopia = path.join(pasta, 'copia-pre-migracao.db')
    await sqlite.backup(caminhoCopia)
    runMigrations(sqlite)
    const migrado = conteudo(sqlite, tabelas(sqlite))

    const copia = new BetterSqlite3(caminhoCopia)
    try {
      expect((copia.prepare('SELECT MAX(version) v FROM schema_migrations').get() as { v: number }).v).toBe(66)
      expect(tabelas(copia)).toEqual(antigas)
      expect(runMigrations(copia)).toBe(VERSAO_ATUAL_MIGRATIONS)
      expect(conteudo(copia, tabelas(copia))).toEqual(migrado)
    } finally {
      copia.close()
    }

    const caminho = sqlite.name
    sqlite.close()
    sqlite = new BetterSqlite3(caminho)
    sqlite.pragma('foreign_keys = ON')
    expect(runMigrations(sqlite)).toBe(VERSAO_ATUAL_MIGRATIONS)
    expect(conteudo(sqlite, tabelas(sqlite))).toEqual(migrado)
    expect(checkIntegrity(sqlite)).toEqual({ ok: true, detail: 'ok' })
  })
})
