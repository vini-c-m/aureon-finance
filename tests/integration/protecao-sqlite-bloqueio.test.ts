import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { sql } from 'kysely'
import { closeDatabase, openDatabase, TIMEOUT_SQLITE_PADRAO_MS, type OpenedDatabase } from '../../app/persistence/database.js'
import { BancoOcupadoError, VALIDADE_SONDAGEM_MS } from '../../app/persistence/protecao-sqlite.js'

/**
 * Bloqueio EXTERNO do SQLite (outro processo segurando o banco), com banco descartável e uma segunda conexão que faz o papel do outro
 * processo. O better-sqlite3 é síncrono: a espera é de verdade (o timeout curto mantém o teste rápido). Prova: falha rápida sem acumular
 * esperas, recuperação imediata, leitura que não prova escrita, transações sem gravação parcial e ROLLBACK/COMMIT nunca barrados.
 */
const TIMEOUT_MS = 150

let pasta: string
let caminho: string
let banco: OpenedDatabase
let externo: BetterSqlite3.Database

const linhas = async (): Promise<number> => Number((await sql<{ n: number }>`select count(*) as n from zz_bloqueio`.execute(banco.db)).rows[0]!.n)
const inserir = async (valor: string) => sql`insert into zz_bloqueio (valor) values (${valor})`.execute(banco.db)
const aguardarValidade = () => new Promise((resolve) => setTimeout(resolve, VALIDADE_SONDAGEM_MS + 30))
const medir = async (operacao: () => Promise<unknown>): Promise<{ ms: number; erro: unknown }> => {
  const inicio = Date.now()
  try {
    await operacao()
    return { ms: Date.now() - inicio, erro: null }
  } catch (erro) {
    return { ms: Date.now() - inicio, erro }
  }
}

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-protecao-sqlite-'))
  caminho = path.join(pasta, 'aureon.db')
  banco = openDatabase(caminho, { timeoutMs: TIMEOUT_MS })
  banco.sqlite.exec('create table zz_bloqueio (id integer primary key, valor text not null)')
  externo = new BetterSqlite3(caminho, { timeout: 0 })
})

afterEach(async () => {
  if (externo.inTransaction) externo.exec('ROLLBACK')
  externo.close()
  await closeDatabase(banco)
  banco.sqlite.close()
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('configuração', () => {
  it('timeout explícito, configurável e restaurado após cada sondagem', async () => {
    expect(banco.sqlite.pragma('busy_timeout', { simple: true })).toBe(TIMEOUT_MS)
    const padrao = openDatabase(path.join(pasta, 'outro.db'))
    expect(padrao.sqlite.pragma('busy_timeout', { simple: true })).toBe(TIMEOUT_SQLITE_PADRAO_MS)
    padrao.sqlite.close()
    externo.exec('BEGIN EXCLUSIVE')
    await medir(() => inserir('a')) // abre o disjuntor
    await medir(() => inserir('b')) // sondagem sem espera
    expect(banco.sqlite.pragma('busy_timeout', { simple: true })).toBe(TIMEOUT_MS)
  })

  it('valor inválido no ambiente cai no padrão', () => {
    process.env['AUREON_SQLITE_TIMEOUT_MS'] = 'abc'
    try {
      const b = openDatabase(path.join(pasta, 'env.db'))
      expect(b.sqlite.pragma('busy_timeout', { simple: true })).toBe(TIMEOUT_SQLITE_PADRAO_MS)
      b.sqlite.close()
    } finally {
      delete process.env['AUREON_SQLITE_TIMEOUT_MS']
    }
  })
})

describe('sem bloqueio', () => {
  it('leitura, escrita e transação funcionam e o disjuntor continua fechado', async () => {
    await inserir('a')
    await banco.db.transaction().execute(async (trx) => {
      await sql`insert into zz_bloqueio (valor) values ('b')`.execute(trx)
      await sql`insert into zz_bloqueio (valor) values ('c')`.execute(trx)
    })
    expect(await linhas()).toBe(3)
    expect(banco.disjuntor.aberto()).toBe(false)
  })

  it('erro que não é de bloqueio (violação de restrição) é repassado intacto e não abre o disjuntor', async () => {
    const { erro } = await medir(() => sql`insert into zz_bloqueio (valor) values (null)`.execute(banco.db))
    expect(erro).toBeInstanceOf(Error)
    expect(erro).not.toBeInstanceOf(BancoOcupadoError)
    expect(String((erro as Error).message)).toMatch(/NOT NULL/i)
    expect(banco.disjuntor.aberto()).toBe(false)
  })
})

describe('BEGIN EXCLUSIVE (bloqueia leitura e escrita)', () => {
  it('a primeira leitura espera o timeout; as seguintes falham na hora; liberar recupera sem reiniciar', async () => {
    await inserir('antes')
    externo.exec('BEGIN EXCLUSIVE')
    const primeira = await medir(() => linhas())
    expect(primeira.erro).toBeInstanceOf(BancoOcupadoError)
    expect((primeira.erro as BancoOcupadoError).code).toBe('SQLITE_BUSY')
    expect(primeira.ms).toBeGreaterThanOrEqual(TIMEOUT_MS * 0.5)
    expect(banco.disjuntor.abertoLeitura()).toBe(true)
    expect(banco.disjuntor.abertoEscrita()).toBe(true)

    const rajada = await medir(async () => {
      for (let i = 0; i < 40; i++) {
        const r = await medir(() => linhas())
        expect(r.erro).toBeInstanceOf(BancoOcupadoError)
      }
    })
    expect(rajada.ms).toBeLessThan(TIMEOUT_MS * 4) // 40 consultas sem acumular 40 esperas

    externo.exec('ROLLBACK')
    await aguardarValidade()
    expect(await linhas()).toBe(1)
    expect(banco.disjuntor.abertoLeitura()).toBe(false)
    expect(banco.disjuntor.abertoEscrita()).toBe(true) // a leitura não prova que a escrita voltou: só uma escrita sondada fecha este
    await inserir('depois')
    expect(banco.disjuntor.aberto()).toBe(false)
    expect(await linhas()).toBe(2)
  })

  it('escrita sob bloqueio falha sem gravar; depois de liberar, repetir grava exatamente uma vez', async () => {
    externo.exec('BEGIN EXCLUSIVE')
    expect((await medir(() => inserir('x'))).erro).toBeInstanceOf(BancoOcupadoError)
    expect((await medir(() => inserir('x'))).erro).toBeInstanceOf(BancoOcupadoError)
    externo.exec('ROLLBACK')
    await aguardarValidade()
    expect(await linhas()).toBe(0)
    await inserir('x')
    expect(await linhas()).toBe(1)
    expect(banco.disjuntor.aberto()).toBe(false)
  })
})

describe('BEGIN IMMEDIATE (bloqueia só escrita)', () => {
  it('leituras continuam disponíveis; escrita falha rápido; leitura bem-sucedida NÃO libera a escrita', async () => {
    await inserir('antes')
    externo.exec('BEGIN IMMEDIATE')
    expect(await linhas()).toBe(1) // leitura segue funcionando durante um RESERVED externo
    const primeira = await medir(() => inserir('x'))
    expect(primeira.erro).toBeInstanceOf(BancoOcupadoError)
    expect(banco.disjuntor.abertoEscrita()).toBe(true)
    expect(banco.disjuntor.abertoLeitura()).toBe(false) // sem indisponibilidade artificial da leitura

    for (let i = 0; i < 20; i++) expect(await linhas()).toBe(1) // leituras bem-sucedidas...
    expect(banco.disjuntor.abertoEscrita()).toBe(true) // ...não provam que a escrita está disponível
    const rajada = await medir(async () => {
      for (let i = 0; i < 30; i++) expect((await medir(() => inserir('x'))).erro).toBeInstanceOf(BancoOcupadoError)
    })
    expect(rajada.ms).toBeLessThan(TIMEOUT_MS * 4)

    externo.exec('ROLLBACK')
    await aguardarValidade()
    await inserir('depois')
    expect(await linhas()).toBe(2)
    expect(banco.disjuntor.aberto()).toBe(false)
  })

  it('a sondagem de escrita não grava nada nem deixa transação aberta', async () => {
    externo.exec('BEGIN IMMEDIATE')
    await medir(() => inserir('x'))
    externo.exec('ROLLBACK')
    await aguardarValidade()
    await inserir('y') // sondagem (BEGIN IMMEDIATE + ROLLBACK) e depois a escrita real
    expect(banco.sqlite.inTransaction).toBe(false)
    expect(await linhas()).toBe(1)
  })
})

describe('transações', () => {
  it('bloqueio ANTES da transação: nada é gravado e a conexão não fica em transação', async () => {
    externo.exec('BEGIN IMMEDIATE')
    const { erro } = await medir(() =>
      banco.db.transaction().execute(async (trx) => {
        await sql`insert into zz_bloqueio (valor) values ('a')`.execute(trx)
        await sql`insert into zz_bloqueio (valor) values ('b')`.execute(trx)
      })
    )
    expect(erro).toBeInstanceOf(BancoOcupadoError)
    expect(banco.sqlite.inTransaction).toBe(false)
    externo.exec('ROLLBACK')
    expect(await linhas()).toBe(0)
  })

  it('bloqueio DURANTE a transação (COMMIT não consegue o lock): ROLLBACK não é barrado, nada é gravado, repetir grava uma vez', async () => {
    externo.exec('BEGIN')
    externo.prepare('select count(*) from zz_bloqueio').get() // leitor externo segura SHARED: impede o COMMIT
    const { erro } = await medir(() =>
      banco.db.transaction().execute(async (trx) => {
        await sql`insert into zz_bloqueio (valor) values ('a')`.execute(trx)
        await sql`insert into zz_bloqueio (valor) values ('b')`.execute(trx)
      })
    )
    expect(erro).toBeInstanceOf(BancoOcupadoError)
    expect(banco.sqlite.inTransaction).toBe(false) // o ROLLBACK passou mesmo com o disjuntor aberto
    expect(banco.disjuntor.abertoEscrita()).toBe(true)
    externo.exec('ROLLBACK')
    await aguardarValidade()
    expect(await linhas()).toBe(0)
    await banco.db.transaction().execute(async (trx) => {
      await sql`insert into zz_bloqueio (valor) values ('a')`.execute(trx)
      await sql`insert into zz_bloqueio (valor) values ('b')`.execute(trx)
    })
    expect(await linhas()).toBe(2)
    expect(banco.disjuntor.aberto()).toBe(false)
  })

  it('erro no meio de uma operação composta desfaz tudo e não abre o disjuntor', async () => {
    const { erro } = await medir(() =>
      banco.db.transaction().execute(async (trx) => {
        await sql`insert into zz_bloqueio (valor) values ('a')`.execute(trx)
        throw new Error('falha de regra no meio')
      })
    )
    expect(String((erro as Error).message)).toBe('falha de regra no meio')
    expect(banco.sqlite.inTransaction).toBe(false)
    expect(await linhas()).toBe(0)
    expect(banco.disjuntor.aberto()).toBe(false)
  })

  it('COMMIT de uma transação já aberta passa mesmo com o disjuntor aberto (nunca barrado)', async () => {
    // Abre o disjuntor de escrita com um bloqueio externo e libera; a transação seguinte começa, escreve e confirma normalmente.
    externo.exec('BEGIN IMMEDIATE')
    await medir(() => inserir('x'))
    externo.exec('ROLLBACK')
    await aguardarValidade()
    await banco.db.transaction().execute(async (trx) => {
      await sql`insert into zz_bloqueio (valor) values ('ok')`.execute(trx)
    })
    expect(await linhas()).toBe(1)
  })
})
