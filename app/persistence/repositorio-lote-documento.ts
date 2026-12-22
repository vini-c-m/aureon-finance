import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { aplicarCorrecaoClassificacaoNaTransacao, type OpcoesVigenciaCorrecao } from './repositorio-classificacao.js'
import { ChaveLoteReutilizadaError, RecusaLoteError } from './repositorio-lote-classificacao.js'
import type { AcoesCorrecaoClassificacao } from '../domain/classificacao.js'

/**
 * Correção em lote por SELEÇÃO EXPLÍCITA — as movimentações de uma fatura que o usuário marcou, não um grupo calculado.
 * Mesma persistência do lote de grupo (`classificacao_lote`/`_item`, snapshot por item, reversão que nunca sobrescreve o que mudou depois), então
 * `reverterLote` desfaz os dois. Diferenças deliberadas:
 * - decisão manual anterior só é sobrescrita quando o usuário pediu EXPLICITAMENTE (`permitirManual`); o que não foi selecionado nunca é tocado;
 * - a seleção pode DEFINIR categoria/tipo ou LIMPAR a classificação (devolve ao estado sem categoria);
 * - lote nunca ensina regra (só a correção individual ensina) — sem efeito colateral em conhecimento aprendido.
 */
export interface EntradaLoteDocumento {
  chaveSolicitacao: string
  rotulo: string
  documentoFisicoId: string
  /** O que o lote define (ou `limpar`). Guardado em `alvo_json` no mesmo formato do lote de grupo, mais o documento. */
  alvo: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null; limpar: boolean }
  acoes: AcoesCorrecaoClassificacao
  itens: ReadonlyArray<{ entidadeDefinitivaId: number; versaoEsperada: number }>
  permitirManual: boolean
  vigencia?: OpcoesVigenciaCorrecao
}

export async function registrarLoteDocumento(db: Kysely<Database>, e: EntradaLoteDocumento): Promise<{ loteId: number; aplicados: number; manuaisSobrescritas: number }> {
  if (e.itens.length === 0) throw new RecusaLoteError('invalido')
  return db.transaction().execute(async (trx) => {
    const existente = await trx.selectFrom('classificacao_lote').select('id').where('chave_solicitacao', '=', e.chaveSolicitacao).executeTakeFirst()
    if (existente) throw new ChaveLoteReutilizadaError()
    const agora = new Date().toISOString()
    const lote = await trx
      .insertInto('classificacao_lote')
      .values({
        chave_solicitacao: e.chaveSolicitacao,
        rotulo: e.rotulo,
        origem_tipo: 'documento',
        sentido: 'documento',
        alvo_json: JSON.stringify({ ...e.alvo, documentoFisicoId: e.documentoFisicoId, permitiuManual: e.permitirManual }),
        quantidade: e.itens.length,
        estado: 'aplicado',
        criado_em: agora,
        revertido_em: null,
        chave_reversao: null
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    let manuaisSobrescritas = 0
    for (const item of e.itens) {
      const antes = await trx.selectFrom('classificacao_financeira').selectAll().where('entidade_definitiva_id', '=', item.entidadeDefinitivaId).executeTakeFirst()
      if (antes?.origem === 'manual') {
        if (!e.permitirManual) throw new RecusaLoteError('conflito_versao') // decisão manual nunca é sobrescrita sem pedido explícito
        manuaisSobrescritas++
      }
      const r = await aplicarCorrecaoClassificacaoNaTransacao(trx, item.entidadeDefinitivaId, item.versaoEsperada, e.acoes, { origem: 'manual' }, e.vigencia)
      if (!r.sucesso) throw new RecusaLoteError(r.motivo === 'conflito_versao' ? 'conflito_versao' : 'vigencia')
      await trx
        .insertInto('classificacao_lote_item')
        .values({
          lote_id: lote.id,
          entidade_definitiva_id: item.entidadeDefinitivaId,
          versao_antes: item.versaoEsperada,
          versao_depois: r.versao,
          snapshot_antes_json: antes ? JSON.stringify(antes) : null,
          revertido: 0,
          motivo_nao_revertido: null
        })
        .execute()
    }
    return { loteId: lote.id, aplicados: e.itens.length, manuaisSobrescritas }
  })
}
