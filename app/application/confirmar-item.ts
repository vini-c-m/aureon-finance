import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { confirmarItem, type MotivoConfirmacaoRecusada } from '../persistence/repositorio-promocao.js'
import { aplicarClassificacaoPorRegra } from './classificar-por-regra.js'
import { aplicarClassificacaoPatrimonialPorRegra } from './classificar-posicao-por-regra.js'
import type { ConfirmarItemInput, ConfirmarItemResult } from './ipc-contract.js'

/** Payload de IPC malformado — validação de fronteira defensiva, mesmo padrão dos demais handlers. */
export class PayloadConfirmacaoInvalidoError extends Error {}

export function validarConfirmarItemInput(input: unknown): ConfirmarItemInput {
  if (typeof input !== 'object' || input === null) {
    throw new PayloadConfirmacaoInvalidoError('payload ausente')
  }
  const { itemPropostoId } = input as Record<string, unknown>
  if (typeof itemPropostoId !== 'number' || !Number.isInteger(itemPropostoId)) {
    throw new PayloadConfirmacaoInvalidoError('itemPropostoId inválido')
  }
  return { itemPropostoId }
}

const MENSAGEM_POR_MOTIVO: Readonly<Record<MotivoConfirmacaoRecusada, string>> = {
  item_nao_encontrado: 'Este item não foi encontrado. Atualize a lista e tente novamente.',
  decisao_pendente: 'Este item ainda tem uma decisão pendente — resolva-a antes de confirmar.',
  a_receber: 'Este provento ainda não tem data de pagamento: fica em "A receber" e entra em recebidos quando o crédito aparecer na conta.',
  valor_invalido: 'Não foi possível confirmar este item.'
}

/**
 * Orquestra a promoção Proposta → entidade definitiva e, em
 * seguida, a classificação automática por regra determinística: motor de
 * Despesas (F3-F, TabRegras/histórico/categoriaEmissor) para Transacao;
 * motor de taxonomia patrimonial (Fase 4, Código Ativo/nome → Categoria/
 * Subcategoria) para Posição. Ligação única dos dois motores ao fluxo
 * real: acontece depois que `entidade_definitiva` já existe e está
 * rastreável, nunca a muta (cada motor só escreve em
 * `classificacao_financeira`/`classificacao_historico`). Receita nunca
 * entra em nenhum dos dois motores (`resultado.tipo` já distingue os
 * três).
 *
 * Falha/ausência de regra NUNCA impede a confirmação: o `try/catch` aqui
 * garante que um erro inesperado na classificação automática (ex.: taxonomia
 * ainda não importada) nunca vaze como "confirmação falhou" — a entidade
 * definitiva já foi persistida com sucesso antes desta chamada.
 */
export async function confirmarItemEReavaliar(
  db: Kysely<Database>,
  input: ConfirmarItemInput
): Promise<ConfirmarItemResult> {
  const resultado = await confirmarItem(db, input.itemPropostoId)
  if (!resultado.confirmado) {
    return { confirmado: false, reaproveitado: false, mensagem: MENSAGEM_POR_MOTIVO[resultado.motivo], ...(resultado.motivo === 'a_receber' ? { aReceber: true as const } : {}) }
  }

  if (resultado.tipo === 'transacao') {
    try {
      // Regra aprendida só para ocorrência NOVA: reapresentar um documento já confirmado (reaproveitado) nunca reclassifica o passado.
      await aplicarClassificacaoPorRegra(db, resultado.entidadeId, { usarAprendidas: !resultado.reaproveitado })
    } catch (error) {
      console.error('[aureon] falha ao aplicar classificação automática por regra:', error)
    }
  } else if (resultado.tipo === 'posicao-observada') {
    try {
      await aplicarClassificacaoPatrimonialPorRegra(db, resultado.entidadeId)
    } catch (error) {
      console.error('[aureon] falha ao aplicar classificação patrimonial automática:', error)
    }
  }

  return { confirmado: true, reaproveitado: resultado.reaproveitado, tipo: resultado.tipo }
}
