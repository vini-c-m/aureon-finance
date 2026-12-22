import BetterSqlite3 from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import type { Database as Schema } from './schema.js'
import { runMigrations, verificarCompatibilidadeSchema } from './migrations.js'
import { protegerConexaoSqlite, type DisjuntorSqlite } from './protecao-sqlite.js'

/**
 * Espera máxima por um bloqueio externo do banco durante o uso normal. O better-sqlite3 é síncrono: durante a espera o main process
 * inteiro fica parado, então o valor é curto. O app tem instância única e conexão única — nenhuma operação legítima do próprio app
 * aguarda outra —, de modo que só processos externos seguram o banco, e por pouco tempo. Configurável por `AUREON_SQLITE_TIMEOUT_MS`
 * (0 a 30000) ou pelo parâmetro de `openDatabase`.
 */
export const TIMEOUT_SQLITE_PADRAO_MS = 1000
/** Espera da abertura e das migrations (uma única vez por execução, antes de qualquer tela): mantém o valor histórico do better-sqlite3. */
const TIMEOUT_ABERTURA_MS = 5000

function timeoutConfigurado(explicito: number | undefined): number {
  const bruto = explicito ?? (process.env['AUREON_SQLITE_TIMEOUT_MS'] === undefined ? undefined : Number(process.env['AUREON_SQLITE_TIMEOUT_MS']))
  return bruto !== undefined && Number.isInteger(bruto) && bruto >= 0 && bruto <= 30_000 ? bruto : TIMEOUT_SQLITE_PADRAO_MS
}

export interface OpenedDatabase {
  sqlite: BetterSqlite3.Database
  db: Kysely<Schema>
  migrationVersion: number
  path: string
  /** Estado do disjuntor de bloqueio externo (ver `protecao-sqlite.ts`). */
  disjuntor: DisjuntorSqlite
}

export function openDatabase(path: string, opcoes: { timeoutMs?: number } = {}): OpenedDatabase {
  const sqlite = new BetterSqlite3(path, { timeout: TIMEOUT_ABERTURA_MS })
  // Antes de qualquer escrita: banco de versão futura/desconhecida ou ilegível é recusado (o arquivo fica intacto) e a conexão é fechada.
  try {
    verificarCompatibilidadeSchema(sqlite)
  } catch (e) {
    sqlite.close()
    throw e
  }
  // Sem WAL: aplicação de escritor único local; jornal padrão evita
  // arquivos -wal/-shm residuais (e o lock que eles causam em testes no
  // Windows) sem ganho real para este caso de uso.
  sqlite.pragma('foreign_keys = ON')

  const migrationVersion = runMigrations(sqlite)

  const timeoutMs = timeoutConfigurado(opcoes.timeoutMs)
  sqlite.pragma(`busy_timeout = ${timeoutMs}`)
  const disjuntor = protegerConexaoSqlite(sqlite, timeoutMs)

  const db = new Kysely<Schema>({
    dialect: new SqliteDialect({ database: sqlite })
  })

  return { sqlite, db, migrationVersion, path, disjuntor }
}

export async function closeDatabase(opened: OpenedDatabase): Promise<void> {
  await opened.db.destroy()
}

export interface CheckResult {
  ok: boolean
  detail: string
}

export function checkIntegrity(sqlite: BetterSqlite3.Database): CheckResult {
  const rows = sqlite.pragma('integrity_check') as Array<{ integrity_check: string }>
  const detail = rows.map((row) => row.integrity_check).join('; ')
  return { ok: detail === 'ok', detail }
}

export function checkForeignKeys(sqlite: BetterSqlite3.Database): CheckResult {
  const rows = sqlite.pragma('foreign_key_check') as unknown[]
  return { ok: rows.length === 0, detail: rows.length === 0 ? 'ok' : JSON.stringify(rows) }
}
