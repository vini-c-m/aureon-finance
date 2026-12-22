import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import { VERSAO_POLITICA_FINALIDADE, type DirecaoFinalidade } from '../domain/finalidade-nao-identificada.js'

/**
 * Persistência do estado "Finalidade não identificada". Derivado das classificações atuais e recalculado POR INTEIRO a cada rodada: o que passou a ter classificação legítima sai, o que
 * perdeu a classificação entra. Nada aqui classifica nem altera a entidade financeira; a leitura exige que o estado ainda seja válido (ver `listarLinhasParaRevisaoLote`).
 */
type Db = Kysely<Database> | Transaction<Database>

export interface FinalidadeCalculada {
  entidadeId: number
  direcao: DirecaoFinalidade
  valorCentavos: number
}

export interface ResultadoSubstituicaoFinalidade {
  adicionadas: number
  removidas: number
  mantidas: number
}

export async function substituirFinalidadeNaoIdentificada(db: Kysely<Database>, calculadas: readonly FinalidadeCalculada[], agora: string = new Date().toISOString()): Promise<ResultadoSubstituicaoFinalidade> {
  return db.transaction().execute(async (trx) => {
    const atuais = await trx.selectFrom('finalidade_nao_identificada').selectAll().execute()
    const porId = new Map(atuais.map((a) => [a.entidade_definitiva_id, a]))
    const novas = new Map(calculadas.map((c) => [c.entidadeId, c]))
    const resultado: ResultadoSubstituicaoFinalidade = { adicionadas: 0, removidas: 0, mantidas: 0 }
    for (const a of atuais) {
      if (novas.has(a.entidade_definitiva_id)) continue
      await trx.deleteFrom('finalidade_nao_identificada').where('entidade_definitiva_id', '=', a.entidade_definitiva_id).execute()
      resultado.removidas += 1
    }
    for (const c of calculadas) {
      const antes = porId.get(c.entidadeId)
      if (antes === undefined) {
        await trx.insertInto('finalidade_nao_identificada').values({ entidade_definitiva_id: c.entidadeId, direcao: c.direcao, valor_centavos: c.valorCentavos, origem: 'politica-materialidade', politica_versao: VERSAO_POLITICA_FINALIDADE, criada_em: agora }).execute()
        resultado.adicionadas += 1
      } else if (antes.direcao !== c.direcao || antes.valor_centavos !== c.valorCentavos || antes.politica_versao !== VERSAO_POLITICA_FINALIDADE) {
        await trx.updateTable('finalidade_nao_identificada').set({ direcao: c.direcao, valor_centavos: c.valorCentavos, politica_versao: VERSAO_POLITICA_FINALIDADE }).where('entidade_definitiva_id', '=', c.entidadeId).execute()
        resultado.adicionadas += 1
      } else {
        resultado.mantidas += 1
      }
    }
    return resultado
  })
}

/** Entre os `ids`, os que estão marcados como "Finalidade não identificada". */
export async function idsComFinalidadeNaoIdentificada(db: Db, ids: readonly number[]): Promise<Set<number>> {
  const resultado = new Set<number>()
  for (let i = 0; i < ids.length; i += 500) {
    const lote = ids.slice(i, i + 500)
    const linhas = await db.selectFrom('finalidade_nao_identificada').select('entidade_definitiva_id as id').where('entidade_definitiva_id', 'in', lote).execute()
    for (const l of linhas) resultado.add(l.id)
  }
  return resultado
}
