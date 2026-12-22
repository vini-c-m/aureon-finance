import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { closeDatabase, openDatabase } from '../../app/persistence/database.js'
import { abrirBancoProtegido } from '../../app/persistence/abrir-banco-protegido.js'
import { ErroSchemaIncompativel } from '../../app/persistence/erro-schema-incompativel.js'
import { runMigrations, runMigrationsParcialSomenteParaTestes, VERSAO_ATUAL_MIGRATIONS } from '../../app/persistence/migrations.js'
import { pastaBackupPreMigracao } from '../../app/persistence/backup-pre-migracao.js'

/**
 * Proteção contra schema futuro/desconhecido/ilegível. Só bancos descartáveis em pasta temporária. Em todo cenário RECUSADO o arquivo fica byte a byte idêntico
 * nenhum backup nem arquivo auxiliar é criado e nenhuma migration roda.
 */
let dir: string
let banco: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-schema-futuro-'))
  banco = path.join(dir, 'aureon.db')
})
afterEach(() => {
  try {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    /* handle do SQLite no Windows */
  }
})

const protecao = () => ({ diretorioBackup: pastaBackupPreMigracao(banco) })
const hash = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex')
const listagem = () => readdirSync(dir).sort()
const protegido = (p = banco) => abrirBancoProtegido(p, { diretorioBackup: pastaBackupPreMigracao(p) })

function criarAte(versao: number): void {
  const s = new BetterSqlite3(banco)
  runMigrationsParcialSomenteParaTestes(s, versao)
  s.close()
}
function escrever(sql: string): void {
  const s = new BetterSqlite3(banco)
  s.exec(sql)
  s.close()
}
const versoes = () => {
  const s = new BetterSqlite3(banco, { readonly: true })
  try {
    return (s.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version)
  } finally {
    s.close()
  }
}

async function recusa(codigo: string) {
  const antes = { h: hash(banco), arquivos: listagem() }
  await expect(protegido()).rejects.toMatchObject({ name: 'ErroSchemaIncompativel', codigo })
  expect(hash(banco)).toBe(antes.h) // arquivo original intacto
  expect(listagem()).toEqual(antes.arquivos) // nenhum backup, journal ou arquivo auxiliar
  expect(existsSync(pastaBackupPreMigracao(banco))).toBe(false)
  // os outros caminhos de abertura também recusam, sem escrever
  expect(() => openDatabase(banco)).toThrow(ErroSchemaIncompativel)
  expect(hash(banco)).toBe(antes.h)
  expect(listagem()).toEqual(antes.arquivos)
}

describe('bancos aceitos', () => {
  it('banco novo: cria o schema atual', async () => {
    const o = await protegido()
    expect(o.migrationVersion).toBe(VERSAO_ATUAL_MIGRATIONS)
    await closeDatabase(o)
  })

  it('schema atual (63): abre sem backup e sem mudar nada', async () => {
    criarAte(VERSAO_ATUAL_MIGRATIONS)
    const antes = hash(banco)
    const o = await protegido()
    expect(o.migrationVersion).toBe(VERSAO_ATUAL_MIGRATIONS)
    await closeDatabase(o)
    expect(existsSync(pastaBackupPreMigracao(banco))).toBe(false)
    expect(hash(banco)).toBe(antes)
  })

  it('schema antigo compatível: backup verificado da versão original e migrations até o alvo', async () => {
    criarAte(30)
    const o = await protegido()
    expect(o.migrationVersion).toBe(VERSAO_ATUAL_MIGRATIONS)
    await closeDatabase(o)
    const backups = readdirSync(pastaBackupPreMigracao(banco)).filter((n) => n.endsWith('.db'))
    expect(backups.length).toBe(1)
    expect(backups[0]).toContain('aureon-v30-antes-das-migrations')
  })
})

describe('bancos recusados (arquivo intacto, sem backup, sem migration)', () => {
  it('schema 64 (futuro)', async () => {
    criarAte(VERSAO_ATUAL_MIGRATIONS)
    escrever(`INSERT INTO schema_migrations (version, applied_at) VALUES (${VERSAO_ATUAL_MIGRATIONS + 1}, '2099-01-01T00:00:00.000Z')`)
    await recusa('versao-futura')
  })

  it('histórico com lacuna e versão 99: as migrations 31–63 NÃO são aplicadas', async () => {
    criarAte(30)
    escrever("INSERT INTO schema_migrations (version, applied_at) VALUES (99, '2099-01-01T00:00:00.000Z')")
    await recusa('versao-futura')
    expect(versoes().at(-1)).toBe(99)
    expect(versoes().includes(31)).toBe(false)
  })

  it('versão desconhecida DENTRO da faixa (lacuna de numeração) e versão que não é inteiro', async () => {
    criarAte(VERSAO_ATUAL_MIGRATIONS)
    escrever("INSERT INTO schema_migrations (version, applied_at) VALUES (-3, '2099-01-01T00:00:00.000Z')")
    await recusa('versao-desconhecida')
  })

  it('arquivo ilegível (não é um banco SQLite): não é tratado como banco vazio', async () => {
    writeFileSync(banco, Buffer.from('isto não é um banco de dados sqlite, mas tem bytes suficientes para ser recusado'.repeat(20)))
    await recusa('banco-ilegivel')
  })

  it('banco com tabelas de outro programa (sem o histórico do Aureon)', async () => {
    escrever('CREATE TABLE contatos (id INTEGER PRIMARY KEY, nome TEXT)')
    await recusa('banco-nao-aureon')
  })
})

describe('defesa no aplicador de migrations', () => {
  it('runMigrations direto numa conexão com versão futura lança antes de qualquer escrita', () => {
    criarAte(30)
    escrever("INSERT INTO schema_migrations (version, applied_at) VALUES (99, '2099-01-01T00:00:00.000Z')")
    const antes = hash(banco)
    const s = new BetterSqlite3(banco)
    try {
      expect(() => runMigrations(s)).toThrow(ErroSchemaIncompativel)
    } finally {
      s.close()
    }
    expect(hash(banco)).toBe(antes)
    expect(versoes().includes(31)).toBe(false)
  })
})
