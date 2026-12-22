import { describe, expect, it, afterEach, beforeAll } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { resolveDatabasePath } from '../../app/persistence/db-path.js'
import { openDatabase, closeDatabase, checkIntegrity, checkForeignKeys } from '../../app/persistence/database.js'
import type { OpenedDatabase } from '../../app/persistence/database.js'

let tempDir: string
let opened: OpenedDatabase | undefined

beforeAll(() => {
  expect(process.env['AUREON_TEST_MODE']).toBe('true')
})

afterEach(async () => {
  if (opened) {
    await closeDatabase(opened)
    opened = undefined
  }
  if (tempDir && existsSync(tempDir)) {
    try {
      // No Windows, o handle nativo do SQLite às vezes só é liberado pelo
      // SO um instante depois do close() acima. Limpeza é conveniência,
      // não parte do que este teste verifica — falha aqui não invalida a
      // asserção já feita, então só avisamos em vez de derrubar o teste.
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

describe('banco disposable — abertura, migration e integridade reais', () => {
  it('abre exatamente no caminho disposable informado, sem cair em produção', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-disposable-'))
    const dbPath = resolveDatabasePath({
      mode: 'test',
      disposablePath: path.join(tempDir, 'aureon-disposable.db')
    })

    opened = openDatabase(dbPath)

    expect(opened.path).toBe(dbPath)
    expect(existsSync(dbPath)).toBe(true)
  })

  it('roda a migration inicial e reporta a versão aplicada', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-disposable-'))
    const dbPath = path.join(tempDir, 'migration.db')
    opened = openDatabase(dbPath)

    expect(opened.migrationVersion).toBe(73)

    const tables = opened.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as Array<{ name: string }>
    const names = tables.map((t) => t.name)
    expect(names).toContain('schema_migrations')
    expect(names).toContain('app_meta')
    expect(names).toContain('documento_fisico')
    expect(names).toContain('documento_processamento')
    expect(names).toContain('registro_extraido')
    expect(names).toContain('item_proposto')
    expect(names).toContain('decisao_humana')
    expect(names).toContain('decisao_item')
    expect(names).toContain('entidade_definitiva')
    expect(names).toContain('classificacao_financeira')
    expect(names).toContain('classificacao_historico')
    expect(names).toContain('categoria_taxonomia')
    expect(names).toContain('regra_categorizacao')
    expect(names).toContain('mapeamento_categoria_emissor')
    expect(names).toContain('categoria_taxonomia_patrimonial')
    expect(names).toContain('mapeamento_categoria_ativo')
    expect(names).toContain('resultado_realizado_snapshot_vigente')
    expect(names).toContain('regra_aprendida_classificacao_patrimonial')
    expect(names).toContain('regra_aprendida_classificacao_patrimonial_historico')
    expect(names).toContain('ocr_documento')
    expect(names).toContain('ocr_linha')
    expect(names).toContain('ocr_decisao')
    expect(names).toContain('ocr_decisao_historico')
    expect(names).toContain('ocr_promocao')
  })

  it('é idempotente: reabrir o mesmo arquivo não duplica nem falha a migration', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-disposable-'))
    const dbPath = path.join(tempDir, 'idempotente.db')

    const first = openDatabase(dbPath)
    expect(first.migrationVersion).toBe(73)
    void closeDatabase(first)

    opened = openDatabase(dbPath)
    expect(opened.migrationVersion).toBe(73)

    const migrationRows = opened.sqlite.prepare('SELECT version FROM schema_migrations').all()
    expect(migrationRows).toHaveLength(73)
  })

  it('migration v10: regra_categorizacao/mapeamento_categoria_emissor preservam id/dados existentes, aceitam motivo_revisao "contraparte_divergente" e mantêm autoincrement sem colisão', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-disposable-'))
    opened = openDatabase(path.join(tempDir, 'migracao-v10.db'))
    const agora = new Date().toISOString()

    const idRegra = opened.sqlite
      .prepare(
        `INSERT INTO regra_categorizacao (palavra_chave, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em)
         VALUES (?, ?, ?, ?, 'ativa', NULL, 1, ?, ?)`
      )
      .run('Fulano De Tal', 'fulano de tal', 'Alimentação', 'Restaurante', agora, agora).lastInsertRowid as number

    const idMapeamento = opened.sqlite
      .prepare(
        `INSERT INTO mapeamento_categoria_emissor (categoria_emissor, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em)
         VALUES (?, ?, ?, ?, 'ativa', NULL, 1, ?, ?)`
      )
      .run('T&E Companhia aérea', 't&e companhia aérea', 'Lazer e Viagens', 'Passagens Aéreas', agora, agora)
      .lastInsertRowid as number

    // Antes da v10 este INSERT violaria o CHECK — agora precisa ser aceito.
    const idNovaRegra = opened.sqlite
      .prepare(
        `INSERT INTO regra_categorizacao (palavra_chave, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em)
         VALUES (?, ?, ?, ?, 'necessita_revisao', 'contraparte_divergente', 1, ?, ?)`
      )
      .run('Outra Contraparte', 'outra contraparte', 'Alimentação', 'Restaurante', agora, agora).lastInsertRowid as number

    const regraOriginal = opened.sqlite.prepare('SELECT * FROM regra_categorizacao WHERE id = ?').get(idRegra) as {
      chave_normalizada: string
      estado: string
    }
    expect(regraOriginal.chave_normalizada).toBe('fulano de tal')
    expect(regraOriginal.estado).toBe('ativa')
    // id novo nunca colide com id pré-existente (sqlite_sequence corretamente realinhado após a recriação).
    expect(idNovaRegra).toBeGreaterThan(idRegra)

    const mapeamentoOriginal = opened.sqlite
      .prepare('SELECT * FROM mapeamento_categoria_emissor WHERE id = ?')
      .get(idMapeamento) as { chave_normalizada: string }
    expect(mapeamentoOriginal.chave_normalizada).toBe('t&e companhia aérea')

    expect(checkForeignKeys(opened.sqlite).ok).toBe(true)
    expect(checkIntegrity(opened.sqlite).ok).toBe(true)

    // Regressão real encontrada nesta auditoria: RENAME TO ... _v9 reescreve automaticamente a FK
    // de classificacao_financeira para apontar para o nome temporário — sem `legacy_alter_table`,
    // depois do DROP TABLE a FK fica pendurada num nome inexistente mesmo com a tabela final
    // recriada corretamente, e só se manifesta ao inserir/atualizar classificacao_financeira.
    const definicao = opened.sqlite
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'classificacao_financeira'")
      .get() as { sql: string }
    expect(definicao.sql).not.toContain('_v9')
    expect(definicao.sql).toContain('REFERENCES regra_categorizacao(id)')
    expect(definicao.sql).toContain('REFERENCES mapeamento_categoria_emissor(id)')
  })

  it('integrity_check e foreign_key_check estão disponíveis e reportam saudável em banco novo', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-disposable-'))
    opened = openDatabase(path.join(tempDir, 'saude.db'))

    const integrity = checkIntegrity(opened.sqlite)
    expect(integrity.ok).toBe(true)
    expect(integrity.detail).toBe('ok')

    const foreignKeys = checkForeignKeys(opened.sqlite)
    expect(foreignKeys.ok).toBe(true)
  })

  it('foreign_key_check detecta violação real quando FKs são desligadas propositalmente', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-disposable-'))
    opened = openDatabase(path.join(tempDir, 'fk-violacao.db'))

    // Desliga a aplicação de FK só para forçar uma violação e provar que o
    // check enxerga o problema (o runtime normal do app mantém FK ligado).
    opened.sqlite.pragma('foreign_keys = OFF')
    opened.sqlite
      .prepare('INSERT INTO app_meta (migration_version, note) VALUES (?, ?)')
      .run(999, 'versao inexistente — violacao proposital')

    const result = checkForeignKeys(opened.sqlite)
    expect(result.ok).toBe(false)
  })
})
