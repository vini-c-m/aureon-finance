import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'

/** Migration 62: a tabela derivada `natureza_provada` passa a aceitar a regra do Itaú, sem aceitar nenhuma outra; reabrir é idempotente. Banco descartável. */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-mig62-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    /* handle do SQLite no Windows */
  }
})

const entidade = (n: number) => {
  opened.sqlite.pragma('foreign_keys = OFF')
  return n
}

describe('migration 62 — natureza_provada com a regra do Itaú', () => {
  it('aceita as quatro regras e recusa uma desconhecida (CHECK mantido)', () => {
    const inserir = (regra: string, natureza = 'Estorno') =>
      opened.sqlite.prepare('INSERT INTO natureza_provada (entidade_definitiva_id, natureza, regra, par_entidade_id, regra_versao, calculada_em) VALUES (?, ?, ?, NULL, 1, ?)').run(entidade(Math.floor(Math.random() * 1e9)), natureza, regra, '2026-10-30T00:00:00.000Z')
    for (const regra of ['estorno-pix-devolvido', 'estorno-pix-recusado', 'pagamento-fatura-c6-rotulo']) expect(() => inserir(regra, regra.startsWith('pagamento') ? 'PagamentoFatura' : 'Estorno')).not.toThrow()
    expect(() => inserir('estorno-compra-mesma-fatura-itau')).not.toThrow()
    expect(() => inserir('regra-inventada')).toThrow()
    expect(() => inserir('estorno-compra-mesma-fatura-itau', 'Despesa')).toThrow() // natureza continua restrita
  })

  it('reabrir o banco não recria nem apaga linhas (idempotente)', async () => {
    opened.sqlite.pragma('foreign_keys = OFF')
    opened.sqlite.prepare('INSERT INTO natureza_provada (entidade_definitiva_id, natureza, regra, par_entidade_id, regra_versao, calculada_em) VALUES (1, ?, ?, NULL, 2, ?)').run('Estorno', 'estorno-compra-mesma-fatura-itau', '2026-10-30T00:00:00.000Z')
    const arquivo = path.join(tempDir, 'aureon.db')
    await closeDatabase(opened)
    opened = openDatabase(arquivo)
    expect(opened.sqlite.prepare('SELECT COUNT(*) FROM natureza_provada').pluck().get()).toBe(1)
    expect(opened.migrationVersion).toBeGreaterThanOrEqual(62) // migrations posteriores (63) não desfazem a 62
  })
})
