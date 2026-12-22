import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { sql } from 'kysely'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { VALIDADE_SONDAGEM_MS } from '../../app/persistence/protecao-sqlite.js'
import { CODIGO_BANCO_OCUPADO, ehErroBancoOcupado } from '../../app/application/banco-ocupado.js'
import { rejeitandoBancoOcupado } from '../../app/application/rejeitar-banco-ocupado.js'

/**
 * Contrato IPC de "banco ocupado": uma chamada que encontrou o banco ocupado é REJEITADA com código estável — mesmo quando um `catch`
 * interno do handler engoliu o erro e devolveu um resultado plausível (lista vazia, conflito de versão) — e a falha de uma chamada nunca
 * é atribuída a outra simultânea. Banco descartável; o "outro processo" é uma segunda conexão.
 */
const TIMEOUT_MS = 100
let pasta: string
let banco: OpenedDatabase
let externo: BetterSqlite3.Database

// Handlers no mesmo formato dos de `main/index.ts`: engolem qualquer erro e devolvem um resultado "plausível".
const listarEngolindo = async (): Promise<string[]> => {
  try {
    return (await sql<{ valor: string }>`select valor from zz_ipc`.execute(banco.db)).rows.map((r) => r.valor)
  } catch {
    return []
  }
}
const declararEngolindo = async (valor: string): Promise<{ sucesso: boolean; motivo?: string }> => {
  try {
    await sql`insert into zz_ipc (valor) values (${valor})`.execute(banco.db)
    return { sucesso: true }
  } catch {
    return { sucesso: false, motivo: 'conflito_versao' }
  }
}
const esperarValidade = () => new Promise((resolve) => setTimeout(resolve, VALIDADE_SONDAGEM_MS + 30))

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-rejeitar-ocupado-'))
  const caminho = path.join(pasta, 'aureon.db')
  banco = openDatabase(caminho, { timeoutMs: TIMEOUT_MS })
  banco.sqlite.exec('create table zz_ipc (id integer primary key, valor text not null)')
  externo = new BetterSqlite3(caminho, { timeout: 0 })
})
afterEach(async () => {
  if (externo.inTransaction) externo.exec('ROLLBACK')
  externo.close()
  await closeDatabase(banco)
  banco.sqlite.close()
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('contrato', () => {
  it('reconhece o código por mensagem (o Electron só entrega a mensagem ao renderer)', () => {
    expect(ehErroBancoOcupado(new Error(`Error invoking remote method 'x': Error: ${CODIGO_BANCO_OCUPADO}`))).toBe(true)
    expect(ehErroBancoOcupado(new Error('outra falha'))).toBe(false)
    expect(ehErroBancoOcupado(undefined)).toBe(false)
  })
})

describe('rejeitandoBancoOcupado', () => {
  it('sem bloqueio, o resultado passa exatamente como antes', async () => {
    expect(await rejeitandoBancoOcupado(() => declararEngolindo('a'))).toEqual({ sucesso: true })
    expect(await rejeitandoBancoOcupado(() => listarEngolindo())).toEqual(['a'])
  })

  it('leitura que engoliu o erro e devolveria [] é rejeitada — falha nunca vira lista vazia', async () => {
    await declararEngolindo('a')
    externo.exec('BEGIN EXCLUSIVE')
    expect(await listarEngolindo()).toEqual([]) // o comportamento enganoso de antes
    await expect(rejeitandoBancoOcupado(() => listarEngolindo())).rejects.toThrow(CODIGO_BANCO_OCUPADO)
  })

  it('escrita que engoliu o erro e devolveria conflito_versao é rejeitada, sem gravar, e repetir depois grava uma vez', async () => {
    externo.exec('BEGIN IMMEDIATE')
    await expect(rejeitandoBancoOcupado(() => declararEngolindo('x'))).rejects.toThrow(CODIGO_BANCO_OCUPADO)
    externo.exec('ROLLBACK')
    await esperarValidade()
    expect(await listarEngolindo()).toEqual([])
    expect(await rejeitandoBancoOcupado(() => declararEngolindo('x'))).toEqual({ sucesso: true })
    expect(await listarEngolindo()).toEqual(['x'])
  })

  it('atribuição por chamada: sob BEGIN IMMEDIATE, a leitura simultânea passa e só a escrita é rejeitada', async () => {
    await declararEngolindo('a')
    externo.exec('BEGIN IMMEDIATE')
    const [leitura, escrita] = await Promise.allSettled([rejeitandoBancoOcupado(() => listarEngolindo()), rejeitandoBancoOcupado(() => declararEngolindo('b'))])
    expect(leitura).toEqual({ status: 'fulfilled', value: ['a'] })
    expect(escrita.status).toBe('rejected')
    expect(String((escrita as PromiseRejectedResult).reason.message)).toBe(CODIGO_BANCO_OCUPADO)
  })

  it('grava com sucesso e só depois encontra o banco ocupado: a chamada é rejeitada (resultado incerto), a gravação NÃO é desfeita e repetir não duplica', async () => {
    // Handler idempotente (como os reais): grava, depois lê para montar a resposta; entre os dois passos outro programa trava o arquivo.
    banco.sqlite.exec('create unique index zz_ipc_valor on zz_ipc (valor)')
    const gravarELer = async (): Promise<string[]> => {
      await sql`insert or ignore into zz_ipc (valor) values ('ja-gravado')`.execute(banco.db)
      externo.exec('BEGIN EXCLUSIVE') // o bloqueio externo chega depois da gravação confirmada
      try {
        return (await sql<{ valor: string }>`select valor from zz_ipc`.execute(banco.db)).rows.map((r) => r.valor)
      } catch {
        return [] // catch interno engole, como nos handlers reais
      }
    }
    await expect(rejeitandoBancoOcupado(gravarELer)).rejects.toThrow(CODIGO_BANCO_OCUPADO)
    externo.exec('ROLLBACK')
    await esperarValidade()
    expect(await listarEngolindo()).toEqual(['ja-gravado']) // a gravação confirmada permanece: o aviso nunca afirma que foi desfeita
    externo.exec('BEGIN IMMEDIATE')
    externo.exec('ROLLBACK') // (sem efeito; garante que o externo não segura o arquivo)
    await sql`insert or ignore into zz_ipc (valor) values ('ja-gravado')`.execute(banco.db) // repetição manual: idempotente
    expect(await listarEngolindo()).toEqual(['ja-gravado'])
  })

  it('erro que não é de banco ocupado segue intacto (não vira o código)', async () => {
    await expect(rejeitandoBancoOcupado(async () => { throw new Error('falha de regra') })).rejects.toThrow('falha de regra')
  })

  it('recupera quando o bloqueio termina, sem reiniciar', async () => {
    externo.exec('BEGIN EXCLUSIVE')
    await expect(rejeitandoBancoOcupado(() => listarEngolindo())).rejects.toThrow(CODIGO_BANCO_OCUPADO)
    externo.exec('ROLLBACK')
    await esperarValidade()
    expect(await rejeitandoBancoOcupado(() => listarEngolindo())).toEqual([])
  })
})
