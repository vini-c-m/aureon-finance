import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { obterAtivosSemClassificacao } from './ativos-sem-classificacao.js'
import { classificarPosicaoPatrimonialComAprendizadoIpc } from './classificacao-patrimonial-manual-ipc.js'
import { normalizarChaveObservada } from '../domain/mapeamento-categoria-ativo.js'

/**
 * Classificação patrimonial APROVADA por uma pessoa para um ativo específico (conhecimento privado da configuração local — nunca do código distribuído).
 * `ativo` é o rótulo do ativo como a fila "Ativos sem classificação" o mostra (o código B3, ou o nome observado quando não há código); casa por igualdade do texto normalizado,
 * nunca por trecho.
 */
export interface ClassificacaoPatrimonialAprovada {
  ativo: string
  categoria: string
  subcategoria: string
}

export interface ResultadoClassificacoesAprovadas {
  /** Ativos classificados nesta rodada (um por ativo, valendo para todas as ocorrências). */
  aplicadas: number
  /** Aprovações sem ativo pendente correspondente (já classificado, ou ainda não importado). */
  semAtivoPendente: number
  /** Aprovações que a taxonomia não aceita ou cuja gravação falhou; nada é gravado nelas. */
  recusadas: number
}

/**
 * Aplica as classificações aprovadas pelo MESMO caminho da classificação manual com aprendizado (origem `manual`, regra aprendida pela identidade do ativo): a decisão vale para todas
 * as ocorrências e para os próximos meses, e continua revisável como qualquer decisão da pessoa (reclassificar, esquecer a regra). Só toca ativo que AINDA está sem classificação:
 * nunca reescreve classificação existente (manual, regra, catálogo) nem altera quantidade, valor ou identidade. Idempotente: a segunda rodada não encontra nada pendente.
 */
export async function aplicarClassificacoesPatrimoniaisAprovadas(db: Kysely<Database>, aprovadas: readonly ClassificacaoPatrimonialAprovada[]): Promise<ResultadoClassificacoesAprovadas> {
  const resultado: ResultadoClassificacoesAprovadas = { aplicadas: 0, semAtivoPendente: 0, recusadas: 0 }
  if (aprovadas.length === 0) return resultado
  const fila = await obterAtivosSemClassificacao(db)
  if (fila.estado !== 'ok') return resultado
  const porRotulo = new Map(fila.ativos.map((a) => [normalizarChaveObservada(a.rotulo), a]))
  for (const aprovada of aprovadas) {
    const ativo = porRotulo.get(normalizarChaveObservada(aprovada.ativo))
    if (ativo === undefined) {
      resultado.semAtivoPendente += 1
      continue
    }
    try {
      const r = await classificarPosicaoPatrimonialComAprendizadoIpc(db, { entidadeDefinitivaId: ativo.entidadeReferenciaId, versaoEsperada: ativo.versao, categoria: aprovada.categoria, subcategoria: aprovada.subcategoria })
      if (r.sucesso) resultado.aplicadas += 1
      else resultado.recusadas += 1
    } catch {
      resultado.recusadas += 1
    }
  }
  return resultado
}
