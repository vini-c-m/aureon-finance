import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { RegimeLeitura } from './regime-leitura-santander.js'
import { NOME_VARIAVEL_FILTRO_VIGENCIA_SANTANDER, resolverModoFiltroVigenciaSantander } from './filtro-vigencia-santander.js'
import { NOME_VARIAVEL_FILTRO_VIGENCIA_ITAU, resolverModoFiltroVigenciaItau } from './filtro-vigencia-itau.js'
import { NOME_VARIAVEL_COMPETENCIA_ITAU_POR_VENCIMENTO, resolverModoCompetenciaItau } from './competencia-itau-por-vencimento.js'

export interface EntradaRegimeDeLeitura {
  /** `AUREON_TEST_MODE === 'true'` (banco descartável explícito). */
  modoTeste: boolean
  /** Variáveis de ambiente (injetável: o processo principal passa `process.env`). Só lidas em modo de teste. */
  env: Record<string, string | undefined>
}

/**
 * Regime de leitura efetivo (os três gates), reavaliado a cada leitura: a prontidão muda com o banco. Regra de ativação única em
 * `regime-gate.ts`: produção = gates ligados; teste sem override = igual à produção; override explícito pode desligar.
 * Competência Itaú é gate COMPOSTO (só avaliada com a vigência Itaú ativa e confirmada).
 */
export async function resolverRegimeDeLeitura(db: Kysely<Database>, entrada: EntradaRegimeDeLeitura): Promise<RegimeLeitura> {
  const { modoTeste, env } = entrada
  const [modo, modoItau] = await Promise.all([
    resolverModoFiltroVigenciaSantander(db, { modoTeste, solicitacao: env[NOME_VARIAVEL_FILTRO_VIGENCIA_SANTANDER] }),
    resolverModoFiltroVigenciaItau(db, { modoTeste, solicitacao: env[NOME_VARIAVEL_FILTRO_VIGENCIA_ITAU] })
  ])
  const filtroVigenciaItau = modoItau.ativo
  const itauIndeterminado = modoItau.ativo && modoItau.itauIndeterminado
  const modoCompetenciaItau = resolverModoCompetenciaItau({
    modoTeste,
    solicitacao: env[NOME_VARIAVEL_COMPETENCIA_ITAU_POR_VENCIMENTO],
    filtroVigenciaItauAtivo: filtroVigenciaItau,
    itauIndeterminado
  })
  return {
    filtroVigenciaSantander: modo.ativo,
    santanderIndeterminado: modo.ativo && modo.santanderIndeterminado,
    filtroVigenciaItau,
    itauIndeterminado,
    atribuirCompetenciaItau: modoCompetenciaItau.ativo
  }
}
