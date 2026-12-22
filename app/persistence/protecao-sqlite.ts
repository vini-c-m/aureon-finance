import type BetterSqlite3 from 'better-sqlite3'
import { contextoOcupacao } from './contexto-ocupacao.js'

/**
 * Proteção da conexão contra bloqueio externo do SQLite (outro processo segurando o banco).
 *
 * O better-sqlite3 é síncrono: enquanto espera o `busy_timeout`, o main process do Electron inteiro fica parado (a janela congela). Sem
 * proteção, cada consulta de uma tela esperaria o timeout inteiro, uma depois da outra. Aqui:
 *  - o primeiro SQLITE_BUSY vira `BancoOcupadoError` e ABRE o disjuntor do tipo afetado (leitura ou escrita);
 *  - enquanto aberto, as próximas operações do mesmo tipo falham na hora, SEM esperar, a menos que uma sondagem sem espera
 *    (`busy_timeout = 0`) prove que o banco já está disponível para AQUELE tipo de operação — então o disjuntor fecha imediatamente;
 *  - a sondagem de leitura nunca prova disponibilidade de escrita: escrita sonda com `BEGIN IMMEDIATE` + `ROLLBACK` (não grava nada);
 *  - `ROLLBACK`/`COMMIT`/`END` nunca são barrados (a transação aberta precisa poder terminar) e dentro de uma transação não se sonda;
 *  - a sondagem também custa (no Windows, uma tentativa de lock recusada gasta ~15-30 ms): o resultado negativo vale por
 *    `VALIDADE_SONDAGEM_MS`, então uma rajada de operações paga uma sondagem, não uma por operação.
 * Nunca transforma erro em sucesso e nunca altera o resultado de uma operação que o SQLite executou.
 */
export class BancoOcupadoError extends Error {
  /** Mesmo código do SQLite, para quem já inspeciona `error.code`. */
  readonly code = 'SQLITE_BUSY'
  constructor(causa?: unknown) {
    super('O banco de dados está ocupado. Tente novamente em instantes.', causa === undefined ? undefined : { cause: causa })
    this.name = 'BancoOcupadoError'
    const contexto = contextoOcupacao.getStore()
    if (contexto) contexto.ocupado = true
  }
}

export interface DisjuntorSqlite {
  /** `true` quando alguma operação de leitura ou de escrita está sendo recusada sem espera. */
  aberto(): boolean
  abertoLeitura(): boolean
  abertoEscrita(): boolean
}

/** Por quanto tempo uma sondagem que achou o banco ocupado dispensa nova sondagem. É também o atraso máximo para perceber a liberação. */
export const VALIDADE_SONDAGEM_MS = 50

const ENCERRAMENTO_DE_TRANSACAO = /^\s*(rollback|commit|end|release)\b/i
const LEITURA = /^\s*(select|explain|pragma)\b/i
const CTE = /^\s*with\b/i
const ESCRITA_EM_CTE = /\b(insert|update|delete|replace)\b/i

const ehOcupado = (erro: unknown): boolean => {
  const codigo = (erro as { code?: unknown } | null)?.code
  return typeof codigo === 'string' && /^SQLITE_(BUSY|LOCKED)/.test(codigo)
}

const ehLeitura = (sql: string): boolean => LEITURA.test(sql) || (CTE.test(sql) && !ESCRITA_EM_CTE.test(sql))

export function protegerConexaoSqlite(sqlite: BetterSqlite3.Database, timeoutMs: number): DisjuntorSqlite {
  let bloqueioLeitura = false
  let bloqueioEscrita = false
  let ocupadoVistoEmLeitura = 0
  let ocupadoVistoEmEscrita = 0
  const prepararOriginal = sqlite.prepare.bind(sqlite) as (sql: string) => BetterSqlite3.Statement

  const semEspera = <T>(sondar: () => T): T => {
    sqlite.pragma('busy_timeout = 0')
    try {
      return sondar()
    } finally {
      sqlite.pragma(`busy_timeout = ${timeoutMs}`)
    }
  }
  const leituraDisponivel = (): boolean => {
    try {
      semEspera(() => prepararOriginal('select 1 from sqlite_master limit 1').get())
      return true
    } catch (erro) {
      if (ehOcupado(erro)) return false
      throw erro
    }
  }
  const escritaDisponivel = (): boolean => {
    try {
      semEspera(() => sqlite.exec('BEGIN IMMEDIATE'))
    } catch (erro) {
      if (ehOcupado(erro)) return false
      throw erro
    }
    // Só existe para adquirir (e soltar) o direito de escrever: nada foi gravado.
    if (sqlite.inTransaction) sqlite.exec('ROLLBACK')
    return true
  }

  /** Falha na hora quando o banco já é conhecido como ocupado para este tipo de operação e a sondagem sem espera confirma. */
  const antes = (sql: string): void => {
    if (!bloqueioLeitura && !bloqueioEscrita) return
    if (ENCERRAMENTO_DE_TRANSACAO.test(sql) || sqlite.inTransaction) return
    if (ehLeitura(sql)) {
      if (!bloqueioLeitura) return
      if (Date.now() - ocupadoVistoEmLeitura < VALIDADE_SONDAGEM_MS) throw new BancoOcupadoError()
      if (leituraDisponivel()) bloqueioLeitura = false
      else {
        ocupadoVistoEmLeitura = Date.now()
        throw new BancoOcupadoError()
      }
    } else {
      if (!bloqueioEscrita) return
      if (Date.now() - ocupadoVistoEmEscrita < VALIDADE_SONDAGEM_MS) throw new BancoOcupadoError()
      if (escritaDisponivel()) {
        bloqueioEscrita = false
        bloqueioLeitura = false
      } else {
        ocupadoVistoEmEscrita = Date.now()
        throw new BancoOcupadoError()
      }
    }
  }

  const executar = <T>(sql: string, operacao: () => T): T => {
    antes(sql)
    try {
      return operacao()
    } catch (erro) {
      if (!ehOcupado(erro)) throw erro
      if (ehLeitura(sql)) {
        bloqueioLeitura = bloqueioEscrita = true
        ocupadoVistoEmLeitura = ocupadoVistoEmEscrita = Date.now()
      } else {
        bloqueioEscrita = true
        ocupadoVistoEmEscrita = Date.now()
      }
      throw erro instanceof BancoOcupadoError ? erro : new BancoOcupadoError(erro)
    }
  }

  sqlite.prepare = ((sql: string) => {
    const instrucao = executar(sql, () => prepararOriginal(sql))
    for (const metodo of ['all', 'get', 'run', 'iterate'] as const) {
      const original = instrucao[metodo].bind(instrucao) as (...args: unknown[]) => unknown
      ;(instrucao as unknown as Record<string, unknown>)[metodo] = (...args: unknown[]) => executar(sql, () => original(...args))
    }
    return instrucao
  }) as typeof sqlite.prepare

  return {
    aberto: () => bloqueioLeitura || bloqueioEscrita,
    abertoLeitura: () => bloqueioLeitura,
    abertoEscrita: () => bloqueioEscrita
  }
}
