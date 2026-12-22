import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { avaliarFinalidadeNaoIdentificada } from '../domain/finalidade-nao-identificada.js'
import { listarLinhasParaRevisaoLote } from '../persistence/repositorio-consulta.js'
import { substituirFinalidadeNaoIdentificada, type FinalidadeCalculada } from '../persistence/repositorio-finalidade-nao-identificada.js'

export interface ResultadoReconhecimentoFinalidade {
  marcadas: number
  removidas: number
  mantidas: number
  /** PIX/TED sem finalidade, mas de valor material: seguem como pendência obrigatória. */
  obrigatorias: number
}

/**
 * Recalcula o estado "Finalidade não identificada" a partir das classificações ATUAIS (sem filtro de vigência: o estado é do lançamento, não da tela). Determinístico e idempotente:
 * reexecutar sem mudança não grava nada; classificação legítima que surgiu depois (regra, prova, natureza, decisão manual) remove o estado sozinha. Nunca altera valor, data, entidade
 * nem classificação. Chamado depois de toda rodada que pode mudar a classificação (promoção, reavaliação, decisão em lote/manual).
 */
export async function reconhecerFinalidadeNaoIdentificada(db: Kysely<Database>): Promise<ResultadoReconhecimentoFinalidade> {
  const calculadas: FinalidadeCalculada[] = []
  let obrigatorias = 0
  for (const l of await listarLinhasParaRevisaoLote(db)) {
    const a = avaliarFinalidadeNaoIdentificada(l)
    if (a.estado === 'sem-finalidade') calculadas.push({ entidadeId: l.id, direcao: a.direcao, valorCentavos: a.valorCentavos })
    else if (a.estado === 'pendencia-obrigatoria') obrigatorias += 1
  }
  const troca = await substituirFinalidadeNaoIdentificada(db, calculadas)
  return { marcadas: troca.adicionadas, removidas: troca.removidas, mantidas: troca.mantidas, obrigatorias }
}

/** Atualização que nunca interrompe quem chama: uma falha vira "estado não atualizado nesta rodada" (a leitura valida o estado de qualquer forma). */
export async function atualizarFinalidadeNaoIdentificada(db: Kysely<Database>): Promise<void> {
  try {
    await reconhecerFinalidadeNaoIdentificada(db)
  } catch (erro) {
    console.error('[aureon] não foi possível atualizar o estado de finalidade não identificada:', erro instanceof Error ? erro.name : 'erro')
  }
}
