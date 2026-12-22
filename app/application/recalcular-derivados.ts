import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { reconhecerTransferenciasProprias, type OpcoesReconhecimento, type ResultadoReconhecimentoTransferencias } from './reconhecer-transferencias-proprias.js'
import { atualizarFinalidadeNaoIdentificada } from './reconhecer-finalidade-nao-identificada.js'
import { promoverItensElegiveis } from './promover-pendentes.js'
import type { RegimeLeitura } from './regime-leitura-santander.js'

/**
 * Recálculo do que é DERIVADO dos lançamentos visíveis (pós-homologação 2027, S2): as provas de transferência (própria, presumida, entre titulares) e a finalidade.
 * Substitutivo e idempotente: refazer sempre converge ao mesmo conjunto. Roda depois de qualquer decisão que muda quais lançamentos as telas enxergam (vigência
 * Santander, escolha de versão, exclusão) — antes só rodava ao importar um documento, e a decisão manual não tinha efeito sobre as provas. Falha PROPAGA (a barreira
 * a trata); diferente da importação, aqui não existe "provas desta rodada ficam de fora": o chamador precisa saber.
 * Sem chave da instalação não há prova possível (como na importação): só a finalidade é recalculada.
 */
export async function recalcularDerivados(db: Kysely<Database>, chaveIdentidadeConta: Uint8Array | undefined, regime: RegimeLeitura, opcoes: OpcoesReconhecimento = {}): Promise<ResultadoReconhecimentoTransferencias | null> {
  const r = chaveIdentidadeConta ? await reconhecerTransferenciasProprias(db, chaveIdentidadeConta, regime, opcoes) : null
  await atualizarFinalidadeNaoIdentificada(db)
  return r
}

/** Retomada no boot: a promoção pode ter parado no meio; ela é global e idempotente. */
export async function recalcularDerivadosNoBoot(db: Kysely<Database>, chaveIdentidadeConta: Uint8Array | undefined, regime: RegimeLeitura): Promise<void> {
  await promoverItensElegiveis(db)
  await recalcularDerivados(db, chaveIdentidadeConta, regime, { reclassificarTodas: true })
}
