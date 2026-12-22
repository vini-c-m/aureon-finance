import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { calcularCandidatas } from '../domain/correspondencia-fluxo.js'
import { listarFluxosContaVigentes } from '../persistence/repositorio-vigencia-extrato-conta.js'
import {
  listarCandidatas,
  listarLancamentosSantanderVigentes,
  sincronizarCandidatas,
  type CandidataPersistida,
  type ResultadoSincronizacaoCandidatas
} from '../persistence/repositorio-correspondencia-fluxo.js'

/**
 * Recalcula e persiste as correspondências CANDIDATAS entre a evidência de fluxos BTG e o
 * extrato Santander (e entre contas BTG), a partir SÓ da evidência vigente. Derivado e idempotente:
 * rodar de novo com a mesma evidência não altera nada; uma evidência que deixa de ser vigente
 * desativa (nunca apaga) as candidatas que dependiam dela. Não classifica fluxo, não cria
 * lançamento nem fato contabilizado e não decide equivalência.
 */
export async function recalcularCandidatasDeFluxos(db: Kysely<Database>): Promise<ResultadoSincronizacaoCandidatas> {
  const fluxosBtg = await listarFluxosContaVigentes(db)
  const lancamentosSantander = await listarLancamentosSantanderVigentes(db)
  const calculadas = calcularCandidatas(
    fluxosBtg.map((f) => ({ referencia: f.referencia, contaId: f.contaId, data: f.data, sentido: f.sentido, valorCentavos: f.valorCentavos, meio: f.meio })),
    lancamentosSantander
  )
  return sincronizarCandidatas(db, calculadas)
}

export async function listarCandidatasDeFluxos(db: Kysely<Database>): Promise<CandidataPersistida[]> {
  return listarCandidatas(db)
}
