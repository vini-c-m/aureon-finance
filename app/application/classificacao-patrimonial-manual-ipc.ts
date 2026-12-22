import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { corrigirClassificacaoPatrimonialComAprendizado } from './classificar-posicao-manualmente.js'
import { aplicarRegraAprendidaAsPosicoesSemClassificacao } from './classificar-posicao-por-regra.js'
import { RegraAprendidaInvalidaError } from '../persistence/repositorio-regra-aprendida-patrimonial.js'
import { listarTaxonomiaPatrimonial } from '../persistence/repositorio-taxonomia-patrimonial.js'
import type { ClassificarPatrimonialComAprendizadoInput, ClassificarPatrimonialComAprendizadoResult, TaxonomiaEntradaIpc } from './ipc-contract.js'

/**
 * Tradução IPC ↔ orquestrador de classificação manual patrimonial com
 * aprendizado — mesmo princípio
 * de `classificacao.ts::corrigirClassificacaoIpc` (Despesas): só mapeia
 * payload/resultado para o contrato de IPC, nunca uma segunda
 * implementação da operação. A garantia real (atomicidade, precedência,
 * identidade) é inteira de `corrigirClassificacaoPatrimonialComAprendizado`
 * (`app/application/classificar-posicao-manualmente.ts`).
 */

export class PayloadClassificacaoPatrimonialInvalidoError extends Error {}

export function validarClassificarPatrimonialComAprendizadoInput(raw: unknown): ClassificarPatrimonialComAprendizadoInput {
  if (typeof raw !== 'object' || raw === null) {
    throw new PayloadClassificacaoPatrimonialInvalidoError('payload ausente')
  }
  const input = raw as Record<string, unknown>
  const entidadeDefinitivaId = input['entidadeDefinitivaId']
  if (typeof entidadeDefinitivaId !== 'number' || !Number.isInteger(entidadeDefinitivaId)) {
    throw new PayloadClassificacaoPatrimonialInvalidoError('entidadeDefinitivaId inválido')
  }
  const versaoEsperada = input['versaoEsperada']
  if (typeof versaoEsperada !== 'number' || !Number.isInteger(versaoEsperada) || versaoEsperada < 0) {
    throw new PayloadClassificacaoPatrimonialInvalidoError('versaoEsperada inválida')
  }
  const categoria = input['categoria']
  if (typeof categoria !== 'string' || categoria.length === 0) {
    throw new PayloadClassificacaoPatrimonialInvalidoError('categoria inválida')
  }
  const subcategoria = input['subcategoria']
  if (typeof subcategoria !== 'string' || subcategoria.length === 0) {
    throw new PayloadClassificacaoPatrimonialInvalidoError('subcategoria inválida')
  }
  return { entidadeDefinitivaId, versaoEsperada, categoria, subcategoria }
}

export async function classificarPosicaoPatrimonialComAprendizadoIpc(
  db: Kysely<Database>,
  input: ClassificarPatrimonialComAprendizadoInput
): Promise<ClassificarPatrimonialComAprendizadoResult> {
  try {
    const resultado = await corrigirClassificacaoPatrimonialComAprendizado(db, input.entidadeDefinitivaId, input.versaoEsperada, input.categoria, input.subcategoria)
    if (!resultado.sucesso) {
      if (resultado.motivo === 'conflito_versao') {
        return { sucesso: false, motivo: 'conflito_versao', mensagem: 'Esta posição foi alterada em outro lugar. Atualize os dados e tente novamente.' }
      }
      // 'nao_e_posicao' nunca deveria ocorrer pela UI real (só chamado a partir de linhas de
      // Posição já carregadas) — tratado como erro técnico genérico, nunca exposto tecnicamente.
      return { sucesso: false, motivo: 'invalido', mensagem: 'Não foi possível classificar esta posição.' }
    }
    // A decisão já está gravada; levar a regra às posições iguais ainda sem classificação é um acréscimo idempotente (falha dele nunca desfaz a decisão).
    let propagadas = 0
    if (resultado.regraAprendida !== null) {
      try {
        propagadas = await aplicarRegraAprendidaAsPosicoesSemClassificacao(db, input.entidadeDefinitivaId)
      } catch {
        console.error('[aureon] não foi possível aplicar a regra aprendida às posições iguais já importadas.')
      }
    }
    return { sucesso: true, versao: resultado.classificacao.versao, alterado: resultado.classificacao.alterado, propagadas }
  } catch (error) {
    if (error instanceof RegraAprendidaInvalidaError) {
      return { sucesso: false, motivo: 'invalido', mensagem: 'Categoria/Subcategoria inválida.' }
    }
    throw error
  }
}

/** Taxonomia patrimonial Categoria/Subcategoria (Fase 4) — read-only, popula os selects da classificação manual. */
export async function listarTaxonomiaPatrimonialIpc(db: Kysely<Database>): Promise<TaxonomiaEntradaIpc[]> {
  return listarTaxonomiaPatrimonial(db)
}
