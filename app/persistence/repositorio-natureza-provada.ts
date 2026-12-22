import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import { VERSAO_REGRA_NATUREZA_PROVADA, type LinhaParaNatureza, type NaturezaProvada, type NaturezaProvadaCalculada } from '../domain/prova-natureza-lancamento.js'
import { extrairDataTransacao, extrairTextoClassificacao } from './repositorio-consulta.js'

/**
 * Persistência da natureza PROVADA por pareamento documental exato. Derivada dos documentos importados e recalculada por inteiro a cada rodada: o que deixou
 * de ser provado sai, o que passou a ser entra. Nada aqui classifica; a classificação lê `obterNaturezaProvada`. Idempotente.
 */
type Db = Kysely<Database> | Transaction<Database>

const ORIGENS = ['lancamento-santander', 'lancamento-c6', 'lancamento-fatura-c6', 'lancamento-fatura-itau', 'lancamento-fatura-santander']

/** Lançamentos ativos das origens que participam dos pareamentos, com o texto observado e a data ISO. */
export async function listarLinhasParaNatureza(db: Db): Promise<LinhaParaNatureza[]> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .leftJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .leftJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .select(['ed.id as id', 'ip.tipo as origemTipo', 'ed.valor_principal_centavos as centavos', 'ed.payload_json as payload', 'dp.documento_fisico_id as documentoId'])
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .where('ip.tipo', 'in', ORIGENS)
    .orderBy('ed.id')
    .execute()
  const saida: LinhaParaNatureza[] = []
  for (const l of linhas) {
    const payload = JSON.parse(l.payload) as Record<string, unknown>
    const data = extrairDataTransacao(l.origemTipo, payload)
    // As faturas Itaú e Santander imprimem só "dd/mm" (sem o ano): é a data que as regras de estorno comparam, sempre dentro do mesmo documento.
    if (!(l.origemTipo === 'lancamento-fatura-itau' || l.origemTipo === 'lancamento-fatura-santander' ? /^\d{2}\/\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/).test(data)) continue
    saida.push({ entidadeId: l.id, documentoId: l.documentoId ?? `entidade:${l.id}`, origemTipo: l.origemTipo, data, centavos: l.centavos, texto: extrairTextoClassificacao(l.origemTipo, payload) })
  }
  return saida
}

export interface ResultadoSubstituicaoNaturezas {
  adicionadas: number[]
  removidas: number[]
  mantidas: number
}

export async function substituirNaturezasProvadas(db: Kysely<Database>, calculadas: readonly NaturezaProvadaCalculada[], agora: string = new Date().toISOString()): Promise<ResultadoSubstituicaoNaturezas> {
  return db.transaction().execute(async (trx) => {
    const atuais = await trx.selectFrom('natureza_provada').selectAll().execute()
    const porId = new Map(atuais.map((p) => [p.entidade_definitiva_id, p]))
    const novas = new Map(calculadas.map((p) => [p.entidadeId, p]))
    const resultado: ResultadoSubstituicaoNaturezas = { adicionadas: [], removidas: [], mantidas: 0 }
    for (const p of atuais) {
      if (!novas.has(p.entidade_definitiva_id)) {
        await trx.deleteFrom('natureza_provada').where('entidade_definitiva_id', '=', p.entidade_definitiva_id).execute()
        resultado.removidas.push(p.entidade_definitiva_id)
      }
    }
    for (const p of calculadas) {
      const antes = porId.get(p.entidadeId)
      if (antes === undefined) {
        await trx
          .insertInto('natureza_provada')
          .values({ entidade_definitiva_id: p.entidadeId, natureza: p.natureza, regra: p.regra, par_entidade_id: p.parEntidadeId, regra_versao: VERSAO_REGRA_NATUREZA_PROVADA, calculada_em: agora })
          .execute()
        resultado.adicionadas.push(p.entidadeId)
      } else if (antes.natureza !== p.natureza || antes.regra !== p.regra || antes.par_entidade_id !== p.parEntidadeId || antes.regra_versao !== VERSAO_REGRA_NATUREZA_PROVADA) {
        await trx
          .updateTable('natureza_provada')
          .set({ natureza: p.natureza, regra: p.regra, par_entidade_id: p.parEntidadeId, regra_versao: VERSAO_REGRA_NATUREZA_PROVADA, calculada_em: agora })
          .where('entidade_definitiva_id', '=', p.entidadeId)
          .execute()
        resultado.adicionadas.push(p.entidadeId)
      } else {
        resultado.mantidas += 1
      }
    }
    return resultado
  })
}

/** Natureza provada e a REGRA que a provou (o classificador distingue a prova do Itaú, que cede a uma decisão da pessoa sobre a mesma linha). */
export async function obterNaturezaProvadaComRegra(db: Db, entidadeDefinitivaId: number): Promise<{ natureza: NaturezaProvada; regra: string } | null> {
  const linha = await db.selectFrom('natureza_provada').select(['natureza', 'regra']).where('entidade_definitiva_id', '=', entidadeDefinitivaId).executeTakeFirst()
  return linha === undefined ? null : { natureza: linha.natureza, regra: linha.regra }
}

/** Natureza provada do lançamento, ou `null` quando não há prova. */
export async function obterNaturezaProvada(db: Db, entidadeDefinitivaId: number): Promise<NaturezaProvada | null> {
  const linha = await db.selectFrom('natureza_provada').select('natureza').where('entidade_definitiva_id', '=', entidadeDefinitivaId).executeTakeFirst()
  return linha === undefined ? null : linha.natureza
}
